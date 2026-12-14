-- =====================================================================
-- F1-2 多門店底層（D-057）：先把資料結構放好，完整的多門店功能之後再做
--
--   1. stores：門店。每家商家至少一家「主店」（is_main），新商家自動建立
--   2. 誰能管哪幾家店：memberships.store_scope（all＝全部門店／listed＝只限 member_stores 列的店）
--      老闆＝全部；店長＝自己那一家；區域主管＝列多家；跨店支援的員工＝列多家
--   3. 營運資料記上門店：預約、報價、訂單、公司費用、來源連結、服務人員（主要門店）、
--      班表（那一班在哪家店上，跨店員工用）、營業時間、可預約資源 → 之後各店營收、成本、利潤直接加總
--   4. 檢查函式：main_store_id、can_access_store、my_store_ids（之後門店權限都走這裡）
--
-- 相容性：全部是加法，既有商家的人員權限不變（現有成員一律 all＝看全部門店，跟現在一樣）。
-- 程式沒帶門店時，資料庫自動記到主店，所以部署前的程式照樣能用。
-- 回填門店時暫停「更新時間」觸發器，既有資料的最後更新時間不會被改動。可重複執行。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 門店
-- ---------------------------------------------------------------------
create table if not exists public.stores (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 60),
  is_main     boolean not null default false,
  status      text not null default 'active' check (status in ('active','closed')),
  region      text not null default '' check (char_length(region) <= 30),
  address     text not null default '' check (char_length(address) <= 200),
  phone       text not null default '' check (char_length(phone) <= 30),
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
comment on table public.stores is '門店（分店）。每家商家一家主店；region＝區域（給區域主管與區域報表分組用）';
create unique index if not exists stores_one_main on public.stores(tenant_id) where is_main;
create index if not exists stores_tenant on public.stores(tenant_id, status, sort_order);
drop trigger if exists stores_touch on public.stores;
create trigger stores_touch before update on public.stores for each row execute function public.touch_updated_at();

-- 主店不能停用；每家商家隨時都要有一家主店（換主店＝同一筆交易裡先取消舊的、再設定新的）
create or replace function public.stores_main_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.is_main and new.status <> 'active' then
    raise exception '主店不能停用' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists stores_main_guard on public.stores;
create trigger stores_main_guard before insert or update of is_main, status on public.stores
  for each row execute function public.stores_main_guard();

create or replace function public.stores_main_check()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.tenants where id = new.tenant_id)
     and not exists (select 1 from public.stores where tenant_id = new.tenant_id and is_main) then
    raise exception '每家商家要有一家主店；請先把另一家店設為主店' using errcode = '22023';
  end if;
  return null;
end $$;
drop trigger if exists stores_main_check on public.stores;
create constraint trigger stores_main_check after update of is_main on public.stores
  deferrable initially deferred for each row execute function public.stores_main_check();

-- 現有商家各建一家主店（名稱＝商家名稱；地址沿用線上預約設定裡的地址）
insert into public.stores (tenant_id, name, is_main, address, phone)
select t.id, left(t.name, 60), true, coalesce(left(b.address, 200), ''), coalesce(left(t.contact_phone, 30), '')
  from public.tenants t
  left join public.booking_settings b on b.tenant_id = t.id
 where not exists (select 1 from public.stores s where s.tenant_id = t.id);

-- 新商家自動建主店
create or replace function public.tenant_main_store()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.stores (tenant_id, name, is_main) values (new.id, left(new.name, 60), true);
  return null;
end $$;
drop trigger if exists tenants_main_store on public.tenants;
create trigger tenants_main_store after insert on public.tenants
  for each row execute function public.tenant_main_store();

-- 查主店：用呼叫者自己的身分讀門店表，跟門店表一樣受商家隔離（只查得到自己商家的主店；平台管理員看全部）
create or replace function public.main_store_id(p_tenant uuid)
returns uuid language sql stable security invoker set search_path = public as $$
  select id from public.stores where tenant_id = p_tenant and is_main
$$;

-- ---------------------------------------------------------------------
-- 2. 成員可管的門店
-- ---------------------------------------------------------------------
alter table public.memberships add column if not exists store_scope text not null default 'all'
  check (store_scope in ('all','listed'));
comment on column public.memberships.store_scope is 'all＝全部門店（老闆、既有成員）；listed＝只限 member_stores 列出的門店（店長、區域主管、員工）';
create unique index if not exists memberships_tenant_id_id on public.memberships(tenant_id, id);

create table if not exists public.member_stores (
  tenant_id     uuid not null,
  membership_id uuid not null,
  store_id      uuid not null,
  created_at    timestamptz not null default now(),
  primary key (membership_id, store_id),
  foreign key (tenant_id, membership_id) references public.memberships(tenant_id, id) on delete cascade,
  foreign key (tenant_id, store_id) references public.stores(tenant_id, id) on delete cascade
);
comment on table public.member_stores is '成員可管的門店（store_scope = listed 時才有作用）。區域主管＝列多家';
create index if not exists member_stores_store on public.member_stores(tenant_id, store_id);

-- 這個人能不能看／管這家店（平台管理員可看全部）。不是這家商家的成員一律回 false，不透露門店資訊
create or replace function public.can_access_store(p_tenant uuid, p_store uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_platform_admin() or (
    public.is_member(p_tenant)
    and exists (select 1 from public.stores s where s.id = p_store and s.tenant_id = p_tenant)
    and exists (
      select 1 from public.memberships m
       where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active'
         and (m.store_scope = 'all' or exists (select 1 from public.member_stores ms where ms.membership_id = m.id and ms.store_id = p_store))
    )
  )
$$;

create or replace function public.my_store_ids(p_tenant uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select s.id from public.stores s
   where s.tenant_id = p_tenant and public.can_access_store(p_tenant, s.id)
   order by s.is_main desc, s.sort_order, s.created_at
$$;

revoke execute on function public.main_store_id(uuid) from public, anon;
revoke execute on function public.can_access_store(uuid, uuid) from public, anon;
revoke execute on function public.my_store_ids(uuid) from public, anon;
grant execute on function public.main_store_id(uuid) to authenticated;
grant execute on function public.can_access_store(uuid, uuid) to authenticated;
grant execute on function public.my_store_ids(uuid) to authenticated;

-- 讀取：商家成員看得到自己商家的門店；寫入目前只開給平台管理員（門店管理畫面之後再做）
alter table public.stores enable row level security;
alter table public.member_stores enable row level security;
drop policy if exists stores_read on public.stores;
create policy stores_read on public.stores for select to authenticated
  using (public.is_member(tenant_id) or public.is_platform_admin());
drop policy if exists stores_admin_write on public.stores;
create policy stores_admin_write on public.stores for insert to authenticated with check (public.is_platform_admin());
drop policy if exists stores_admin_update on public.stores;
create policy stores_admin_update on public.stores for update to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists member_stores_read on public.member_stores;
create policy member_stores_read on public.member_stores for select to authenticated
  using (public.has_permission(tenant_id, 'staff.manage') or public.is_platform_admin()
         or exists (select 1 from public.memberships m where m.id = membership_id and m.user_id = auth.uid()));
revoke all on public.stores, public.member_stores from anon, authenticated;
grant select, insert, update on public.stores to authenticated;      -- 不給刪除：門店只能停用
grant select on public.member_stores to authenticated;               -- 寫入只經伺服器（之後的職務設定畫面）
grant all on public.stores, public.member_stores to service_role;

-- ---------------------------------------------------------------------
-- 3. 營運資料記上門店
--    沒帶門店的新資料自動記到主店；門店一定要是同一家商家的店（資料庫外鍵擋）
-- ---------------------------------------------------------------------
create or replace function public.fill_store_id()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.store_id is null then   -- 自動填主店：觸發器自己查，不經過 main_store_id
    select s.id into new.store_id from public.stores s where s.tenant_id = new.tenant_id and s.is_main;
  end if;
  return new;
end $$;

do $$
declare
  t text; touch text;
  tables text[] := array['appointments','quotes','orders','company_expenses','booking_links','staff_members','staff_shifts','business_hours','booking_resources'];
begin
  foreach t in array tables loop
    execute format('alter table public.%I add column if not exists store_id uuid', t);
    -- 回填：暫停更新時間觸發器，既有資料的 updated_at 不變
    select tgname into touch from pg_trigger where tgrelid = format('public.%I', t)::regclass and not tgisinternal
       and tgfoid = 'public.touch_updated_at()'::regprocedure;
    if touch is not null then execute format('alter table public.%I disable trigger %I', t, touch); end if;
    execute format('update public.%I x set store_id = s.id from public.stores s where s.tenant_id = x.tenant_id and s.is_main and x.store_id is null', t);
    if touch is not null then execute format('alter table public.%I enable trigger %I', t, touch); end if;

    execute format('drop trigger if exists %I on public.%I', t || '_fill_store', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.fill_store_id()', t || '_fill_store', t);
    execute format('alter table public.%I alter column store_id set not null', t);
    if not exists (select 1 from pg_constraint where conname = t || '_store_fk') then
      execute format('alter table public.%I add constraint %I foreign key (tenant_id, store_id) references public.stores(tenant_id, id)', t, t || '_store_fk');
    end if;
    execute format('create index if not exists %I on public.%I(tenant_id, store_id)', t || '_store', t);
  end loop;
end $$;

grant select (store_id) on public.appointments to authenticated;   -- 預約只開放部分欄位，門店要另外開

comment on column public.staff_members.store_id is '主要門店；跨店支援看 staff_shifts.store_id（那一班在哪家店）';
comment on column public.staff_shifts.store_id is '這一班在哪家門店上（跨店員工每天可以在不同店）';
comment on column public.appointments.store_id is '預約在哪家門店（各店營收、預約數依此加總）';
comment on column public.orders.store_id is '訂單屬於哪家門店（收款依訂單歸到門店）';
comment on column public.company_expenses.store_id is '費用屬於哪家門店（各店成本、利潤用）';
