-- =====================================================================
-- 第二階段 2-2：客戶資料（D-025 五個設計點）
--   1. 多管道身分：一位客人可綁 LINE／IG／FB／電話／Email…；不憑暱稱自動合併
--      （同管道同一個「外部編號」才算同一人，暱稱可以重複）
--   2. 可自訂銷售階段（每家商家自己新增、改名、排序）
--   3. 各管道聯絡同意紀錄（只新增不修改，最新一筆＝目前狀態）
--   4. 統一客戶時間軸（只新增不修改；多數由資料庫自動寫入，程式寫錯也不會漏）
--   5. 可取消的追蹤任務；客人撤回某管道同意時，該管道的待辦追蹤自動取消（D-031）
-- 本階段追蹤任務只是「提醒自己」，不會自動傳訊給客人（自動傳訊在第 8 階段）。
-- =====================================================================

insert into public.modules (key, name, description, depends_on, sort_order) values
  ('crm', '客戶', '客戶資料、多管道身分、銷售階段、聯絡同意、時間軸、追蹤任務（第二階段）。', '{}', 22)
on conflict (key) do nothing;

insert into public.permissions (key, name, description) values
  ('module.crm', '使用客戶', '查看與維護客戶資料、追蹤任務')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, 'module.crm' from public.roles r where r.tenant_id is null and r.key in ('owner','manager','staff')
on conflict do nothing;

-- 管道清單（設定資料，不寫死在程式；之後新增管道只要加一列）
create table public.contact_channels (
  key         text primary key,
  name        text not null,
  sort_order  int not null default 0
);
insert into public.contact_channels (key, name, sort_order) values
  ('line', 'LINE', 10), ('instagram', 'Instagram', 20), ('facebook', 'Facebook', 30), ('threads', 'Threads', 35),
  ('phone', '電話', 40), ('email', 'Email', 50), ('website', '網站', 60), ('other', '其他', 99);

-- ---------------------------------------------------------------------
-- 銷售階段
-- ---------------------------------------------------------------------
create table public.sales_stages (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 30),
  outcome     text not null default 'open' check (outcome in ('open','won','lost')),  -- 成交／未成交，報表用
  sort_order  int not null default 0,
  status      text not null default 'active' check (status in ('active','archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
create index sales_stages_tenant on public.sales_stages(tenant_id, status, sort_order);
create trigger sales_stages_touch before update on public.sales_stages
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 客戶
-- ---------------------------------------------------------------------
create table public.customers (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null check (char_length(trim(name)) between 1 and 80),
  company      text not null default '' check (char_length(company) <= 80),
  phone        text not null default '' check (char_length(phone) <= 30),
  email        text not null default '' check (char_length(email) <= 120),
  source       text not null default '' check (char_length(source) <= 40),   -- 例：IG 廣告、朋友介紹
  stage_id     uuid,
  owner_id     uuid references auth.users(id),                              -- 負責人
  note         text not null default '' check (char_length(note) <= 2000),
  status       text not null default 'active' check (status in ('active','archived')),
  created_by   uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, stage_id) references public.sales_stages(tenant_id, id)
);
create index customers_tenant on public.customers(tenant_id, status, updated_at desc);
create index customers_stage on public.customers(tenant_id, stage_id);
create trigger customers_touch before update on public.customers
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 多管道身分：同一家商家裡，同一管道的同一個外部編號只能屬於一位客人。
-- 暱稱（display_name）可以重複，系統絕不依暱稱合併。
-- ---------------------------------------------------------------------
create table public.customer_identities (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  customer_id   uuid not null,
  channel       text not null references public.contact_channels(key),
  external_id   text check (external_id is null or char_length(trim(external_id)) between 1 and 200),  -- 例：LINE userId、IG 帳號、電話
  display_name  text not null default '' check (char_length(display_name) <= 80),                       -- 暱稱，只用來顯示
  status        text not null default 'active' check (status in ('active','unlinked')),
  created_by    uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create unique index customer_identities_unique_external
  on public.customer_identities(tenant_id, channel, lower(external_id)) where external_id is not null and status = 'active';
create index customer_identities_customer on public.customer_identities(tenant_id, customer_id);
create trigger customer_identities_touch before update on public.customer_identities
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 聯絡同意紀錄（只新增；最新一筆＝目前狀態）
-- ---------------------------------------------------------------------
create table public.contact_consents (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null,
  customer_id  uuid not null,
  channel      text not null references public.contact_channels(key),
  status       text not null check (status in ('granted','revoked')),
  source       text not null default '' check (char_length(source) <= 120),   -- 例：客人在 LINE 說不要再傳
  recorded_by  uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index contact_consents_customer on public.contact_consents(tenant_id, customer_id, channel, created_at desc);

-- ---------------------------------------------------------------------
-- 追蹤任務
-- ---------------------------------------------------------------------
create table public.follow_up_tasks (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  customer_id    uuid not null,
  title          text not null check (char_length(trim(title)) between 1 and 120),
  due_on         date not null,
  channel        text references public.contact_channels(key),   -- 打算用哪個管道聯絡（可空白）
  assigned_to    uuid references auth.users(id),
  status         text not null default 'open' check (status in ('open','done','cancelled')),
  cancel_reason  text check (cancel_reason is null or char_length(cancel_reason) <= 120),
  completed_at   timestamptz,
  created_by     uuid references auth.users(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index follow_up_tasks_open on public.follow_up_tasks(tenant_id, status, due_on);
create index follow_up_tasks_customer on public.follow_up_tasks(tenant_id, customer_id);
create trigger follow_up_tasks_touch before update on public.follow_up_tasks
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 客戶時間軸（只新增；備註由使用者寫，其餘由資料庫觸發器自動寫）
-- 之後報價、訂單、收款（2-3）也會寫進來
-- ---------------------------------------------------------------------
create table public.customer_events (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null,
  customer_id  uuid not null,
  kind         text not null check (kind in ('created','note','stage','identity','consent','task','quote','order','payment')),
  summary      text not null check (char_length(summary) between 1 and 2000),
  ref_type     text,
  ref_id       text,
  actor_id     uuid,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index customer_events_customer on public.customer_events(tenant_id, customer_id, created_at desc);

-- =====================================================================
-- 自動寫時間軸＋撤回同意時取消追蹤
-- security definer：觸發器以資料庫身分寫入時間軸，使用者本身沒有偽造事件的權限
-- =====================================================================
create or replace function public.channel_name(p_key text)
returns text language sql stable set search_path = public as $$
  select coalesce((select name from public.contact_channels where key = p_key), p_key)
$$;

create or replace function public.crm_log(p_tenant uuid, p_customer uuid, p_kind text, p_summary text, p_ref_type text, p_ref_id text)
returns void language sql security definer set search_path = public as $$
  insert into public.customer_events (tenant_id, customer_id, kind, summary, ref_type, ref_id, actor_id)
  values (p_tenant, p_customer, p_kind, left(p_summary, 2000), p_ref_type, p_ref_id, auth.uid())
$$;

create or replace function public.trg_customer_events()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_old text; v_new text;
begin
  if tg_op = 'INSERT' then
    perform public.crm_log(new.tenant_id, new.id, 'created', '建立客戶資料' || case when new.source <> '' then '（來源：' || new.source || '）' else '' end, 'customer', new.id::text);
    if new.stage_id is not null then
      select name into v_new from public.sales_stages where id = new.stage_id;
      perform public.crm_log(new.tenant_id, new.id, 'stage', '銷售階段：' || coalesce(v_new, '—'), 'customer', new.id::text);
    end if;
  elsif new.stage_id is distinct from old.stage_id then
    select name into v_old from public.sales_stages where id = old.stage_id;
    select name into v_new from public.sales_stages where id = new.stage_id;
    perform public.crm_log(new.tenant_id, new.id, 'stage', '銷售階段：' || coalesce(v_old, '未設定') || ' → ' || coalesce(v_new, '未設定'), 'customer', new.id::text);
  end if;
  return new;
end $$;
create trigger customers_events after insert or update of stage_id on public.customers
  for each row execute function public.trg_customer_events();

create or replace function public.trg_identity_events()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_label text := public.channel_name(new.channel) || coalesce(' ' || nullif(new.display_name, ''), '') || coalesce('（' || new.external_id || '）', '');
begin
  if tg_op = 'INSERT' then
    perform public.crm_log(new.tenant_id, new.customer_id, 'identity', '綁定管道：' || v_label, 'identity', new.id::text);
  elsif new.status <> old.status then
    perform public.crm_log(new.tenant_id, new.customer_id, 'identity', case when new.status = 'unlinked' then '解除綁定：' else '重新綁定：' end || v_label, 'identity', new.id::text);
  end if;
  return new;
end $$;
create trigger customer_identities_events after insert or update of status on public.customer_identities
  for each row execute function public.trg_identity_events();

create or replace function public.trg_consent_events()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  perform public.crm_log(new.tenant_id, new.customer_id, 'consent',
    public.channel_name(new.channel) || case when new.status = 'granted' then ' 同意聯絡' else ' 撤回聯絡同意' end || coalesce('：' || nullif(new.source, ''), ''),
    'consent', new.id::text);
  if new.status = 'revoked' then
    -- 立即取消這個管道的待辦追蹤（D-031：商家或客人要求停止時立即取消相關排程）
    update public.follow_up_tasks
       set status = 'cancelled', cancel_reason = '客人撤回 ' || public.channel_name(new.channel) || ' 聯絡同意'
     where tenant_id = new.tenant_id and customer_id = new.customer_id and channel = new.channel and status = 'open';
    get diagnostics v_count = row_count;
  end if;
  return new;
end $$;
create trigger contact_consents_events after insert on public.contact_consents
  for each row execute function public.trg_consent_events();

create or replace function public.trg_task_events()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.crm_log(new.tenant_id, new.customer_id, 'task', '新增追蹤：' || new.title || '（' || to_char(new.due_on, 'YYYY/MM/DD') || '）', 'task', new.id::text);
  elsif new.status <> old.status then
    perform public.crm_log(new.tenant_id, new.customer_id, 'task',
      case new.status when 'done' then '完成追蹤：' when 'cancelled' then '取消追蹤：' else '重新開啟追蹤：' end || new.title
      || coalesce('（' || case when new.status = 'cancelled' then new.cancel_reason end || '）', ''),
      'task', new.id::text);
  end if;
  return new;
end $$;
create trigger follow_up_tasks_events after insert or update of status on public.follow_up_tasks
  for each row execute function public.trg_task_events();

-- 完成時間由資料庫填
create or replace function public.trg_task_completed_at()
returns trigger language plpgsql as $$
begin
  if new.status = 'done' and old.status <> 'done' then new.completed_at := now(); end if;
  if new.status <> 'done' then new.completed_at := null; end if;
  return new;
end $$;
create trigger follow_up_tasks_completed before update of status on public.follow_up_tasks
  for each row execute function public.trg_task_completed_at();

-- 新開通「客戶」時給預設銷售階段（商家之後可自己改）
create or replace function public.ensure_default_stages(p_tenant uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_module(p_tenant, 'crm') then return; end if;
  if exists (select 1 from public.sales_stages where tenant_id = p_tenant) then return; end if;
  insert into public.sales_stages (tenant_id, name, outcome, sort_order) values
    (p_tenant, '新詢問', 'open', 10), (p_tenant, '洽談中', 'open', 20), (p_tenant, '已報價', 'open', 30),
    (p_tenant, '成交', 'won', 40), (p_tenant, '未成交', 'lost', 50);
end $$;

-- =====================================================================
-- RLS：角色可用「客戶」且商家授權有效；平台管理員唯讀。沒有任何刪除權限。
-- =====================================================================
alter table public.contact_channels    enable row level security;
alter table public.sales_stages        enable row level security;
alter table public.customers           enable row level security;
alter table public.customer_identities enable row level security;
alter table public.contact_consents    enable row level security;
alter table public.follow_up_tasks     enable row level security;
alter table public.customer_events     enable row level security;

create policy catalog_read on public.contact_channels for select to authenticated using (true);

create policy stages_read on public.sales_stages for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
-- 改銷售階段＝改商家的流程設定，需要「商家設定管理」權限
create policy stages_insert on public.sales_stages for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and public.has_permission(tenant_id, 'settings.manage'));
create policy stages_update on public.sales_stages for update to authenticated
  using (public.can_use_module(tenant_id, 'crm') and public.has_permission(tenant_id, 'settings.manage'))
  with check (public.can_use_module(tenant_id, 'crm') and public.has_permission(tenant_id, 'settings.manage'));

create policy customers_read on public.customers for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
create policy customers_insert on public.customers for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and created_by = auth.uid());
create policy customers_update on public.customers for update to authenticated
  using (public.can_use_module(tenant_id, 'crm')) with check (public.can_use_module(tenant_id, 'crm'));

create policy identities_read on public.customer_identities for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
create policy identities_insert on public.customer_identities for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and created_by = auth.uid());
create policy identities_update on public.customer_identities for update to authenticated
  using (public.can_use_module(tenant_id, 'crm')) with check (public.can_use_module(tenant_id, 'crm'));

create policy consents_read on public.contact_consents for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
create policy consents_insert on public.contact_consents for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and recorded_by = auth.uid());

create policy tasks_read on public.follow_up_tasks for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
create policy tasks_insert on public.follow_up_tasks for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and created_by = auth.uid());
create policy tasks_update on public.follow_up_tasks for update to authenticated
  using (public.can_use_module(tenant_id, 'crm')) with check (public.can_use_module(tenant_id, 'crm'));

create policy events_read on public.customer_events for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
-- 使用者只能自己新增「備註」；其他種類只能由資料庫觸發器寫入
create policy events_insert_note on public.customer_events for insert to authenticated
  with check (public.can_use_module(tenant_id, 'crm') and kind = 'note' and actor_id = auth.uid());

-- =====================================================================
-- GRANT（明確列出；tenant_id、customer_id 不開放修改）
-- =====================================================================
-- 先收回 Supabase 預設給的權限（本機與部分專案會自動開放新表），再只開放需要的
revoke all on public.contact_channels, public.sales_stages, public.customers, public.customer_identities,
  public.contact_consents, public.follow_up_tasks, public.customer_events from anon, authenticated;
grant all on public.contact_channels, public.sales_stages, public.customers, public.customer_identities,
  public.contact_consents, public.follow_up_tasks, public.customer_events to service_role;
grant usage, select on all sequences in schema public to service_role;

grant select on public.contact_channels, public.sales_stages, public.customers, public.customer_identities,
  public.contact_consents, public.follow_up_tasks, public.customer_events to authenticated;
grant insert on public.sales_stages, public.customers, public.customer_identities, public.contact_consents,
  public.follow_up_tasks, public.customer_events to authenticated;
grant update (name, outcome, sort_order, status) on public.sales_stages to authenticated;
grant update (name, company, phone, email, source, stage_id, owner_id, note, status) on public.customers to authenticated;
grant update (display_name, status) on public.customer_identities to authenticated;
grant update (title, due_on, channel, assigned_to, status, cancel_reason) on public.follow_up_tasks to authenticated;

revoke execute on function public.crm_log(uuid, uuid, text, text, text, text) from anon, authenticated, public;
revoke execute on function public.ensure_default_stages(uuid) from anon, public;
grant execute on function public.ensure_default_stages(uuid) to authenticated, service_role;
grant execute on function public.channel_name(text) to authenticated, service_role;
