-- =====================================================================
-- 美業 B0＋B1：美業產業模板、預約功能、服務人員、服務項目、班表休假、店內預約與防撞期
--
-- 原則（D-053、D-054）：
--   * 只新增、不改舊：既有的報價、案件、收款、開通、公司費用、社群、IG 程式與資料都不動。
--   * 沒有開通「預約管理」的商家看不到任何預約入口；也讀不到任何預約資料（RLS）。
--   * 每張表都有 tenant_id＋RLS，明確 GRANT。寫入預約一律經過資料庫函式（security definer），函式內自己檢查權限。
--   * 防撞期兩道：函式內重算可約時段＋交易鎖；資料庫排他限制（同一位服務人員、時間重疊、有效預約）擋到最後一刻。
--   * 預約金額欄位只給「看預約金額」權限的人（欄位層級權限＋函式），不靠畫面隱藏。
--   * 可重複執行（if not exists／on conflict）。
-- =====================================================================

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------
-- 1. 美業產業模板（設定只放資料，程式依 config 決定名稱、首頁、手機導覽）
-- ---------------------------------------------------------------------
insert into public.industry_templates (key, name, sort_order, config) values
  ('beauty', '美業（美甲・美睫・美髮・美容）', 15,
   '{"resource_label":"服務人員","customer_label":"顧客","service_label":"服務項目","home":"beauty","mobile_tabs":["home","booking","new","crm","more"]}')
on conflict (key) do nothing;   -- 已經有就不覆蓋（之後的模板版本由多產業底層管理，重跑這個檔案不會改回舊設定）

-- ---------------------------------------------------------------------
-- 2. 功能目錄：沿用既有 booking（第一階段空殼），改名並改成「測試中」才能開給測試商家；
--    另新增「線上預約頁」（B2 使用，依賴 booking）。
-- ---------------------------------------------------------------------
update public.modules
   set name = '預約管理', description = '服務時間、服務人員、班表休假、預約總表與防撞期', group_key = 't_booking',
       dev_status = case when dev_status in ('planned','developing') then 'beta' else dev_status end, stage_label = '美業 B1'
 where key = 'booking';

insert into public.modules (key, name, description, depends_on, sort_order, group_key, dev_status, stage_label) values
  ('booking_page', '線上預約頁', '顧客從社群、官網自己預約；可追蹤預約來源', '{booking}', 12, 't_booking', 'beta', '美業 B2')
on conflict (key) do update set dev_status = 'beta', stage_label = '美業 B2'
  where public.modules.stage_label = '已還原';   -- 用還原檔撤下後要重新部署時，自動恢復成測試中

insert into public.permissions (key, name, description) values
  ('module.booking_page', '使用線上預約頁', ''),
  ('booking.all',   '看全店預約與代約', '看所有服務人員的預約，替任何人建立、改期、取消（預設老闆、店長）'),
  ('booking.setup', '服務與班表設定',   '設定服務項目、服務人員、營業時間、班表與休假（預設老闆、店長）'),
  ('booking.money', '看預約金額',       '看預約的服務金額（預設老闆、店長；員工預設看不到）')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r join public.permissions p on p.key in ('module.booking_page','booking.all','booking.setup','booking.money')
where r.tenant_id is null and r.key in ('owner','manager')
on conflict do nothing;

-- ---------------------------------------------------------------------
-- 3. 預約設定（每家一列）
-- ---------------------------------------------------------------------
create table if not exists public.booking_settings (
  tenant_id            uuid primary key references public.tenants(id) on delete cascade,
  slot_step_min        int  not null default 15 check (slot_step_min in (5,10,15,20,30,60)),
  min_notice_min       int  not null default 60 check (min_notice_min between 0 and 10080),   -- 線上預約至少提前幾分鐘
  max_days_ahead       int  not null default 60 check (max_days_ahead between 1 and 365),
  change_cutoff_hours  int  not null default 24 check (change_cutoff_hours between 0 and 720),  -- 顧客自己改期／取消的期限
  online_requires_confirm boolean not null default false,                                       -- 線上預約先「待確認」
  public_enabled       boolean not null default false,                                          -- 線上預約頁開放
  address              text not null default '' check (char_length(address) <= 200),
  rules_text           text not null default '' check (char_length(rules_text) <= 1000),       -- 改期與取消規則（給顧客看）
  updated_at           timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. 服務人員（可以連結登入帳號，也可以沒有帳號，例如兼職或助理）
-- ---------------------------------------------------------------------
create table if not exists public.staff_members (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  user_id       uuid references auth.users(id) on delete set null,
  display_name  text not null check (char_length(trim(display_name)) between 1 and 30),
  title         text not null default '' check (char_length(title) <= 30),        -- 例：美甲師
  accepts_online boolean not null default true,
  status        text not null default 'active' check (status in ('active','archived')),
  sort_order    int not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index if not exists staff_members_one_user on public.staff_members(tenant_id, user_id) where user_id is not null and status = 'active';
create index if not exists staff_members_tenant on public.staff_members(tenant_id, status, sort_order);
drop trigger if exists staff_members_touch on public.staff_members;
create trigger staff_members_touch before update on public.staff_members for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 5. 服務項目（時長、整理時間、價格、加項、是否開放線上預約）
--    說明：不直接改既有 products（那是報價與案件在用的商品，選了會建案件）；
--    product_id 預留，日後要把服務對應到商品時使用。
-- ---------------------------------------------------------------------
create table if not exists public.booking_services (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  name          text not null check (char_length(trim(name)) between 1 and 60),
  category      text not null default '' check (char_length(category) <= 30),      -- 例：美甲、美睫
  description   text not null default '' check (char_length(description) <= 500),
  duration_min  int  not null check (duration_min between 5 and 720),
  buffer_min    int  not null default 0 check (buffer_min between 0 and 240),     -- 整理、消毒時間
  price         bigint not null default 0 check (price >= 0 and price <= 100000000000),  -- 分
  is_addon      boolean not null default false,                                   -- 加項（例：卸甲）
  online        boolean not null default true,
  product_id    uuid,
  status        text not null default 'active' check (status in ('active','archived')),
  sort_order    int not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, id)
);
create index if not exists booking_services_tenant on public.booking_services(tenant_id, status, sort_order);
drop trigger if exists booking_services_touch on public.booking_services;
create trigger booking_services_touch before update on public.booking_services for each row execute function public.touch_updated_at();

-- 哪些人可以做（沒有任何一列＝所有服務人員都可以）
create table if not exists public.service_staff (
  tenant_id   uuid not null,
  service_id  uuid not null,
  staff_id    uuid not null,
  primary key (service_id, staff_id),
  foreign key (tenant_id, service_id) references public.booking_services(tenant_id, id) on delete cascade,
  foreign key (tenant_id, staff_id)   references public.staff_members(tenant_id, id) on delete cascade
);

-- 限定時段（沒有任何一列＝營業時間內都可以）。例：晚上 19:00 以後只接卸甲
create table if not exists public.service_rules (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  service_id  uuid not null,
  weekday     int  not null check (weekday between 0 and 6),   -- 0 = 週日
  start_time  time not null,
  end_time    time not null,
  check (start_time < end_time),
  foreign key (tenant_id, service_id) references public.booking_services(tenant_id, id) on delete cascade
);
create index if not exists service_rules_service on public.service_rules(tenant_id, service_id);

-- 共用資源（床位、儀器）與數量；預設不用
create table if not exists public.booking_resources (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 30),
  capacity    int  not null default 1 check (capacity between 1 and 50),
  status      text not null default 'active' check (status in ('active','archived')),
  created_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
create table if not exists public.service_resources (
  tenant_id    uuid not null,
  service_id   uuid not null,
  resource_id  uuid not null,
  primary key (service_id, resource_id),
  foreign key (tenant_id, service_id)  references public.booking_services(tenant_id, id) on delete cascade,
  foreign key (tenant_id, resource_id) references public.booking_resources(tenant_id, id) on delete cascade
);

-- ---------------------------------------------------------------------
-- 6. 營業時間、每週班表、單日例外（休假／加開）
-- ---------------------------------------------------------------------
create table if not exists public.business_hours (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  weekday     int  not null check (weekday between 0 and 6),
  open_time   time not null,
  close_time  time not null,
  check (open_time < close_time)
);
create index if not exists business_hours_tenant on public.business_hours(tenant_id, weekday);

create table if not exists public.staff_shifts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  staff_id    uuid not null,
  weekday     int  not null check (weekday between 0 and 6),
  start_time  time not null,
  end_time    time not null,
  check (start_time < end_time),
  foreign key (tenant_id, staff_id) references public.staff_members(tenant_id, id) on delete cascade
);
create index if not exists staff_shifts_staff on public.staff_shifts(tenant_id, staff_id, weekday);

create table if not exists public.staff_time_off (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  staff_id    uuid not null,
  kind        text not null default 'off' check (kind in ('off','extra')),   -- off＝休假／休息；extra＝加開
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  note        text not null default '' check (char_length(note) <= 100),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  check (starts_at < ends_at),
  foreign key (tenant_id, staff_id) references public.staff_members(tenant_id, id) on delete cascade
);
create index if not exists staff_time_off_staff on public.staff_time_off(tenant_id, staff_id, starts_at);

-- ---------------------------------------------------------------------
-- 7. 預約
--   status：pending 待確認、booked 已預約、checked_in 已報到（B3）、in_service 服務中（B3）、done 已完成（B3）、
--           cancelled 取消、no_show 未到。付款狀態另記（B3），不跟預約進度混在一起。
--   block_end：服務結束＋整理時間；防撞期用 [starts_at, block_end)。
--   來源欄位（B2 獲客分析預留）：source_channel、source_link_id、created_by_type。
-- ---------------------------------------------------------------------
create table if not exists public.appointments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  code             text not null unique default public.public_code('B'),
  customer_id      uuid not null,
  staff_id         uuid not null,
  starts_at        timestamptz not null,
  ends_at          timestamptz not null,
  block_end        timestamptz not null,
  party_size       int  not null default 1 check (party_size between 1 and 20),
  status           text not null default 'booked' check (status in ('pending','booked','checked_in','in_service','done','cancelled','no_show')),
  total_amount     bigint not null default 0,     -- 分；欄位層級權限：只有「看預約金額」的人經由函式讀得到
  note             text not null default '' check (char_length(note) <= 500),
  source_channel   text not null default 'staff' check (char_length(source_channel) between 1 and 30),  -- staff／phone／instagram／line／website／link…
  source_link_id   uuid,                        -- B2：從哪一個預約連結進來
  created_by_type  text not null default 'staff' check (created_by_type in ('staff','customer','ai')),
  customer_match   text not null default 'selected' check (customer_match in ('selected','new','phone')),  -- phone＝依電話對應到既有顧客，請店家核對
  idempotency_key  text check (idempotency_key is null or char_length(idempotency_key) between 8 and 80),
  cancel_reason    text check (cancel_reason is null or char_length(cancel_reason) <= 200),
  cancelled_by     text check (cancelled_by is null or cancelled_by in ('staff','customer')),
  manage_token_hash text unique,                -- B2：顧客查詢／改期／取消用（只存雜湊）
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, id),
  check (starts_at < ends_at and ends_at <= block_end),
  -- 延到交易結束才檢查：整家商家刪除時（串聯刪除）順序不影響；平常一樣不能刪掉有預約的顧客、人員
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) deferrable initially deferred,
  foreign key (tenant_id, staff_id)    references public.staff_members(tenant_id, id) deferrable initially deferred
);
create unique index if not exists appointments_idem on public.appointments(tenant_id, idempotency_key) where idempotency_key is not null;
create index if not exists appointments_day on public.appointments(tenant_id, starts_at);
create index if not exists appointments_staff on public.appointments(tenant_id, staff_id, starts_at);
create index if not exists appointments_customer on public.appointments(tenant_id, customer_id, starts_at desc);
drop trigger if exists appointments_touch on public.appointments;
create trigger appointments_touch before update on public.appointments for each row execute function public.touch_updated_at();

-- 最後一道防線：同一位服務人員，有效預約的時間（含整理時間）不能重疊
alter table public.appointments drop constraint if exists appointments_no_overlap;
alter table public.appointments add constraint appointments_no_overlap
  exclude using gist (staff_id with =, tstzrange(starts_at, block_end, '[)') with &&)
  where (status in ('pending','booked','checked_in','in_service'));

-- 服務明細（快照：名稱、時長、價格照預約當下複製；之後改價不影響這筆）
create table if not exists public.appointment_items (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  appointment_id uuid not null,
  service_id    uuid,
  name          text not null,
  duration_min  int  not null,
  buffer_min    int  not null default 0,
  price         bigint not null default 0,
  is_addon      boolean not null default false,
  sort_order    int not null default 0,
  foreign key (tenant_id, appointment_id) references public.appointments(tenant_id, id) on delete cascade
);
create index if not exists appointment_items_appt on public.appointment_items(tenant_id, appointment_id);

-- 共用資源占用（由函式寫入，用來計算床位、儀器數量）
create table if not exists public.appointment_resources (
  tenant_id      uuid not null,
  appointment_id uuid not null,
  resource_id    uuid not null,
  primary key (appointment_id, resource_id),
  foreign key (tenant_id, appointment_id) references public.appointments(tenant_id, id) on delete cascade,
  foreign key (tenant_id, resource_id)    references public.booking_resources(tenant_id, id) deferrable initially deferred
);

-- 預約紀錄（只新增）：建立、改期、確認、取消；誰做的、從哪裡
create table if not exists public.appointment_events (
  id             bigint generated always as identity primary key,
  tenant_id      uuid not null,
  appointment_id uuid not null,
  kind           text not null check (kind in ('created','rescheduled','confirmed','cancelled','status','note')),
  summary        text not null check (char_length(summary) between 1 and 500),
  actor_id       uuid,
  actor_type     text not null default 'staff' check (actor_type in ('staff','customer','system')),
  created_at     timestamptz not null default now(),
  foreign key (tenant_id, appointment_id) references public.appointments(tenant_id, id) on delete cascade
);
create index if not exists appointment_events_appt on public.appointment_events(tenant_id, appointment_id, created_at);

-- 客戶時間軸加上「預約」
alter table public.customer_events drop constraint if exists customer_events_kind_check;
alter table public.customer_events add constraint customer_events_kind_check
  check (kind in ('created','note','stage','identity','consent','task','quote','order','payment','booking'));

-- 追蹤任務預留關聯（商機追蹤、補空檔、回訪用；本階段只建欄位）
alter table public.follow_up_tasks add column if not exists appointment_id uuid references public.appointments(id) on delete set null;
alter table public.follow_up_tasks add column if not exists service_id uuid references public.booking_services(id) on delete set null;
alter table public.follow_up_tasks add column if not exists source_link_id uuid;

-- =====================================================================
-- 權限判斷
-- =====================================================================
create or replace function public.my_staff_ids(p_tenant uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(id), '{}') from public.staff_members
  where tenant_id = p_tenant and user_id = auth.uid() and status = 'active'
$$;

-- 能不能看／操作這一位服務人員的預約：有「看全店」或就是自己
create or replace function public.booking_can_staff(p_tenant uuid, p_staff uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_module(p_tenant, 'booking')
     and (public.has_permission(p_tenant, 'booking.all') or p_staff = any(public.my_staff_ids(p_tenant)))
$$;

-- =====================================================================
-- 可約時段（核心，不檢查呼叫者；只給其他函式用）
--   回傳每位可接的服務人員、每個可開始的時間。條件：
--   人員資格（service_staff）、班表（staff_shifts）＋加開－休假（staff_time_off）、營業時間（business_hours，有設才限制）、
--   服務限定時段（service_rules）、已有預約（含整理時間）、共用資源數量、最早可約時間。
-- =====================================================================
create or replace function public._booking_slots(
  p_tenant uuid, p_day date, p_services uuid[], p_staff uuid default null, p_exclude uuid default null, p_not_before timestamptz default null
) returns table (staff_id uuid, starts_at timestamptz, ends_at timestamptz, block_end timestamptz)
language plpgsql stable security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  v_tz text; v_step int; v_dur int; v_buf int; v_n int; v_dow int;
  v_day_start timestamptz; v_day_end timestamptz;
  s record; w tstzrange; v_win tstzmultirange; v_hours tstzmultirange; v_off tstzmultirange; v_extra tstzmultirange;
  c timestamptz; v_ok boolean; rr record;
begin
  if p_services is null or cardinality(p_services) = 0 then return; end if;
  select t.timezone, coalesce(bs.slot_step_min, 15) into v_tz, v_step
    from public.tenants t left join public.booking_settings bs on bs.tenant_id = t.id where t.id = p_tenant;
  if v_tz is null then return; end if;
  select count(*), coalesce(sum(duration_min), 0), coalesce(max(buffer_min), 0) into v_n, v_dur, v_buf
    from public.booking_services where tenant_id = p_tenant and status = 'active' and id = any(p_services);
  if v_n <> cardinality(array(select distinct unnest(p_services))) or v_dur <= 0 then return; end if;

  v_dow := extract(dow from p_day)::int;
  v_day_start := (p_day::timestamp) at time zone v_tz;
  v_day_end := ((p_day + 1)::timestamp) at time zone v_tz;

  -- 營業時間（沒設定＝不限制）
  select range_agg(tstzrange((p_day + open_time) at time zone v_tz, (p_day + close_time) at time zone v_tz, '[)'))
    into v_hours from public.business_hours where tenant_id = p_tenant and weekday = v_dow;

  for s in
    select sm.id from public.staff_members sm
    where sm.tenant_id = p_tenant and sm.status = 'active' and (p_staff is null or sm.id = p_staff)
      and not exists (  -- 每一項服務都要能做
        select 1 from unnest(p_services) sv(id)
        where exists (select 1 from public.service_staff ss where ss.service_id = sv.id)
          and not exists (select 1 from public.service_staff ss where ss.service_id = sv.id and ss.staff_id = sm.id))
    order by sm.sort_order, sm.display_name
  loop
    select range_agg(tstzrange((p_day + start_time) at time zone v_tz, (p_day + end_time) at time zone v_tz, '[)'))
      into v_win from public.staff_shifts where tenant_id = p_tenant and staff_id = s.id and weekday = v_dow;
    select range_agg(tstzrange(greatest(o.starts_at, v_day_start), least(o.ends_at, v_day_end), '[)'))
      into v_extra from public.staff_time_off o where o.tenant_id = p_tenant and o.staff_id = s.id and o.kind = 'extra'
       and o.starts_at < v_day_end and o.ends_at > v_day_start;
    select range_agg(tstzrange(o.starts_at, o.ends_at, '[)'))
      into v_off from public.staff_time_off o where o.tenant_id = p_tenant and o.staff_id = s.id and o.kind = 'off'
       and o.starts_at < v_day_end and o.ends_at > v_day_start;
    if v_hours is not null and v_win is not null then v_win := v_win * v_hours; end if;
    if v_extra is not null then v_win := coalesce(v_win, '{}'::tstzmultirange) + v_extra; end if;
    if v_win is null then continue; end if;
    if v_off is not null then v_win := v_win - v_off; end if;

    for w in select unnest(v_win) loop
      c := lower(w);
      while c + make_interval(mins => v_dur) <= upper(w) loop
        v_ok := (p_not_before is null or c >= p_not_before);
        -- 已有預約（含整理時間）
        if v_ok and exists (
          select 1 from public.appointments a
          where a.tenant_id = p_tenant and a.staff_id = s.id and a.status in ('pending','booked','checked_in','in_service')
            and (p_exclude is null or a.id <> p_exclude)
            and tstzrange(a.starts_at, a.block_end, '[)') && tstzrange(c, c + make_interval(mins => v_dur + v_buf), '[)')
        ) then v_ok := false; end if;
        -- 服務限定時段：有設定的服務，整段服務都要落在某一個允許區間內
        if v_ok and exists (
          select 1 from unnest(p_services) sv(id)
          where exists (select 1 from public.service_rules r where r.service_id = sv.id)
            and not exists (
              select 1 from public.service_rules r where r.service_id = sv.id and r.weekday = v_dow
                and (p_day + r.start_time) at time zone v_tz <= c
                and (p_day + r.end_time) at time zone v_tz >= c + make_interval(mins => v_dur))
        ) then v_ok := false; end if;
        -- 共用資源數量
        if v_ok then
          for rr in
            select distinct br.id, br.capacity from public.service_resources sr join public.booking_resources br on br.id = sr.resource_id
            where sr.service_id = any(p_services) and br.status = 'active'
          loop
            if (select count(*) from public.appointment_resources ar join public.appointments a on a.id = ar.appointment_id
                where ar.resource_id = rr.id and a.status in ('pending','booked','checked_in','in_service')
                  and (p_exclude is null or a.id <> p_exclude)
                  and tstzrange(a.starts_at, a.block_end, '[)') && tstzrange(c, c + make_interval(mins => v_dur + v_buf), '[)')) >= rr.capacity
            then v_ok := false; exit; end if;
          end loop;
        end if;
        if v_ok then
          staff_id := s.id; starts_at := c; ends_at := c + make_interval(mins => v_dur); block_end := c + make_interval(mins => v_dur + v_buf);
          return next;
        end if;
        c := c + make_interval(mins => v_step);
      end loop;
    end loop;
  end loop;
end $$;
revoke execute on function public._booking_slots(uuid, date, uuid[], uuid, uuid, timestamptz) from anon, authenticated, public;

-- 店內查空檔（登入者）：只回傳自己看得到的服務人員
create or replace function public.booking_slots(p_tenant uuid, p_day date, p_services uuid[], p_staff uuid default null, p_exclude uuid default null)
returns table (staff_id uuid, starts_at timestamptz, ends_at timestamptz, block_end timestamptz)
language sql stable security definer set search_path = public as $$
  select s.* from public._booking_slots(p_tenant, p_day, p_services, p_staff, p_exclude, null) s
  where public.booking_can_staff(p_tenant, s.staff_id)
$$;

-- =====================================================================
-- 建立預約（店內代約；線上預約在 B2 另有公開函式，共用同一套檢查）
-- =====================================================================
create or replace function public._booking_create(
  p_tenant uuid, p_customer uuid, p_staff uuid, p_starts_at timestamptz, p_services uuid[], p_note text,
  p_idem text, p_source text, p_by_type text, p_status text, p_match text, p_not_before timestamptz, p_actor uuid, p_link uuid
) returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare v_id uuid; v_slot record; v_total bigint; v_tz text; v_day date;
begin
  if p_idem is not null then
    select id into v_id from public.appointments where tenant_id = p_tenant and idempotency_key = p_idem;
    if v_id is not null then return v_id; end if;   -- 同一次送出重送（斷線、連按）只回傳原單
  end if;
  -- 同一家商家的預約排隊寫入（共用資源要先算數量再寫）
  perform pg_advisory_xact_lock(hashtextextended('booking:' || p_tenant::text, 0));
  if p_idem is not null then
    select id into v_id from public.appointments where tenant_id = p_tenant and idempotency_key = p_idem;
    if v_id is not null then return v_id; end if;
  end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  v_day := (p_starts_at at time zone v_tz)::date;
  select * into v_slot from public._booking_slots(p_tenant, v_day, p_services, p_staff, null, p_not_before) s where s.starts_at = p_starts_at limit 1;
  if v_slot is null then
    raise exception '這個時段已經沒有空檔（可能剛被預約、不在班表內或服務限定時段外），請重新選擇' using errcode = 'P0001';
  end if;
  select coalesce(sum(price), 0) into v_total from public.booking_services where tenant_id = p_tenant and id = any(p_services);
  begin
    insert into public.appointments (tenant_id, customer_id, staff_id, starts_at, ends_at, block_end, status, total_amount, note,
      source_channel, source_link_id, created_by_type, customer_match, idempotency_key, created_by)
    values (p_tenant, p_customer, p_staff, v_slot.starts_at, v_slot.ends_at, v_slot.block_end, p_status, v_total, left(coalesce(p_note, ''), 500),
      coalesce(nullif(p_source, ''), 'staff'), p_link, p_by_type, p_match, p_idem, p_actor)
    returning id into v_id;
  exception when exclusion_violation then
    raise exception '這個時段剛被預約走了，請重新選擇' using errcode = 'P0001';
  end;
  insert into public.appointment_items (tenant_id, appointment_id, service_id, name, duration_min, buffer_min, price, is_addon, sort_order)
  select p_tenant, v_id, id, name, duration_min, buffer_min, price, is_addon, (case when is_addon then 1000 else 0 end) + sort_order
  from public.booking_services where tenant_id = p_tenant and id = any(p_services);
  insert into public.appointment_resources (tenant_id, appointment_id, resource_id)
  select distinct p_tenant, v_id, sr.resource_id from public.service_resources sr join public.booking_resources br on br.id = sr.resource_id
  where sr.service_id = any(p_services) and br.status = 'active';
  return v_id;
end $$;
revoke execute on function public._booking_create(uuid, uuid, uuid, timestamptz, uuid[], text, text, text, text, text, text, timestamptz, uuid, uuid) from anon, authenticated, public;

create or replace function public._booking_log(p_appt uuid, p_kind text, p_summary text, p_actor_type text)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select tenant_id, customer_id into a from public.appointments where id = p_appt;
  insert into public.appointment_events (tenant_id, appointment_id, kind, summary, actor_id, actor_type)
  values (a.tenant_id, p_appt, p_kind, left(p_summary, 500), auth.uid(), p_actor_type);
  perform public.crm_log(a.tenant_id, a.customer_id, 'booking', left(p_summary, 2000), 'appointment', p_appt::text);
end $$;
revoke execute on function public._booking_log(uuid, text, text, text) from anon, authenticated, public;

create or replace function public._booking_when(p_tenant uuid, p_at timestamptz)
returns text language sql stable security definer set search_path = public as $$
  select to_char(p_at at time zone (select timezone from public.tenants where id = p_tenant), 'MM/DD HH24:MI')
$$;
revoke execute on function public._booking_when(uuid, timestamptz) from anon, authenticated, public;

-- 店內代約：可以選既有顧客，或填姓名（＋電話）新增。電話跟既有顧客相同時沿用原檔，不重複建立。
create or replace function public.book_appointment(
  p_tenant uuid, p_customer uuid, p_new_name text, p_new_phone text, p_staff uuid, p_starts_at timestamptz,
  p_services uuid[], p_note text default '', p_idem text default null, p_source text default 'staff', p_pending boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_customer uuid := p_customer; v_match text := 'selected'; v_id uuid; v_phone text; v_code text; v_staff text;
begin
  if not public.booking_can_staff(p_tenant, p_staff) then raise exception '沒有權限替這位服務人員建立預約' using errcode = '42501'; end if;
  if p_source not in ('staff','phone','walk_in','line','instagram','facebook','website','other') then raise exception '來源不正確' using errcode = '22023'; end if;
  if v_customer is not null then
    if not exists (select 1 from public.customers where id = v_customer and tenant_id = p_tenant and status = 'active') then
      raise exception '找不到這位顧客' using errcode = 'P0002';
    end if;
  else
    if coalesce(trim(p_new_name), '') = '' then raise exception '請選顧客或填寫顧客姓名' using errcode = '22023'; end if;
    v_phone := regexp_replace(coalesce(p_new_phone, ''), '[^0-9+]', '', 'g');
    if v_phone <> '' then
      select id into v_customer from public.customers
       where tenant_id = p_tenant and status = 'active' and regexp_replace(phone, '[^0-9+]', '', 'g') = v_phone
       order by created_at limit 1;
      if v_customer is not null then v_match := 'phone'; end if;
    end if;
    if v_customer is null then
      insert into public.customers (tenant_id, name, phone, source, created_by)
      values (p_tenant, left(trim(p_new_name), 80), left(v_phone, 30), '預約', auth.uid()) returning id into v_customer;
      v_match := 'new';
    end if;
  end if;
  v_id := public._booking_create(p_tenant, v_customer, p_staff, p_starts_at, p_services, p_note, p_idem, p_source, 'staff',
            case when p_pending then 'pending' else 'booked' end, v_match, null, auth.uid(), null);
  select a.code, sm.display_name into v_code, v_staff from public.appointments a join public.staff_members sm on sm.id = a.staff_id where a.id = v_id;
  if not exists (select 1 from public.appointment_events where appointment_id = v_id) then
    perform public._booking_log(v_id, 'created', '建立預約 ' || v_code || '：' || public._booking_when(p_tenant, p_starts_at) || '，' || v_staff, 'staff');
  end if;
  return jsonb_build_object('id', v_id, 'code', v_code, 'customer_id', v_customer, 'customer_match', v_match);
end $$;

-- 改期（可換人）：新時段成功才釋出舊時段；失敗時原預約完全不變
create or replace function public.reschedule_appointment(p_id uuid, p_staff uuid, p_starts_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare a record; v_slot record; v_tz text; v_items uuid[]; v_staff text;
begin
  select * into a from public.appointments where id = p_id;
  if a is null or not public.booking_can_staff(a.tenant_id, a.staff_id) or not public.booking_can_staff(a.tenant_id, p_staff) then
    raise exception '找不到這筆預約或沒有權限' using errcode = '42501';
  end if;
  if a.status not in ('pending','booked') then raise exception '這筆預約目前不能改期' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:' || a.tenant_id::text, 0));
  select array_agg(service_id) into v_items from public.appointment_items where appointment_id = p_id and service_id is not null;
  select timezone into v_tz from public.tenants where id = a.tenant_id;
  select * into v_slot from public._booking_slots(a.tenant_id, (p_starts_at at time zone v_tz)::date, v_items, p_staff, p_id, null) s
   where s.starts_at = p_starts_at limit 1;
  if v_slot is null then raise exception '新的時段沒有空檔，原預約保留不變' using errcode = 'P0001'; end if;
  begin
    update public.appointments set staff_id = p_staff, starts_at = v_slot.starts_at, ends_at = v_slot.ends_at, block_end = v_slot.block_end where id = p_id;
  exception when exclusion_violation then
    raise exception '新的時段剛被預約走了，原預約保留不變' using errcode = 'P0001';
  end;
  select display_name into v_staff from public.staff_members where id = p_staff;
  perform public._booking_log(p_id, 'rescheduled', '改期 ' || a.code || '：' || public._booking_when(a.tenant_id, a.starts_at) || ' → '
    || public._booking_when(a.tenant_id, v_slot.starts_at) || '，' || v_staff, 'staff');
  return jsonb_build_object('id', p_id, 'starts_at', v_slot.starts_at);
end $$;

-- 確認（待確認 → 已預約）、取消、未到
create or replace function public.set_appointment_status(p_id uuid, p_status text, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from public.appointments where id = p_id;
  if a is null or not public.booking_can_staff(a.tenant_id, a.staff_id) then raise exception '找不到這筆預約或沒有權限' using errcode = '42501'; end if;
  if p_status = 'booked' and a.status = 'pending' then
    update public.appointments set status = 'booked' where id = p_id;
    perform public._booking_log(p_id, 'confirmed', '確認預約 ' || a.code, 'staff');
  elsif p_status = 'cancelled' and a.status in ('pending','booked') then
    update public.appointments set status = 'cancelled', cancel_reason = nullif(left(coalesce(p_reason, ''), 200), ''), cancelled_by = 'staff' where id = p_id;
    perform public._booking_log(p_id, 'cancelled', '取消預約 ' || a.code || coalesce('：' || nullif(p_reason, ''), '') || '（時段已釋出）', 'staff');
  elsif p_status = 'no_show' and a.status in ('pending','booked') and a.starts_at <= now() then
    update public.appointments set status = 'no_show' where id = p_id;
    perform public._booking_log(p_id, 'status', '標記未到 ' || a.code, 'staff');
  else
    raise exception '這筆預約目前不能改成這個狀態' using errcode = 'P0001';
  end if;
end $$;

-- 預約金額：只給「看預約金額」的人
create or replace function public.appointment_amounts(p_tenant uuid, p_ids uuid[])
returns table (id uuid, total_amount bigint) language sql stable security definer set search_path = public as $$
  select a.id, a.total_amount from public.appointments a
  where a.tenant_id = p_tenant and a.id = any(p_ids)
    and public.has_permission(p_tenant, 'booking.money') and public.booking_can_staff(p_tenant, a.staff_id)
$$;

-- 第一次使用：還沒有任何服務人員時，把目前登入者加成服務人員（一人工作室不用先建員工）
create or replace function public.ensure_booking_staff(p_tenant uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text;
begin
  if not (public.can_use_module(p_tenant, 'booking') and public.has_permission(p_tenant, 'booking.setup')) then return null; end if;
  if exists (select 1 from public.staff_members where tenant_id = p_tenant) then return null; end if;
  select coalesce(nullif(full_name, ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  insert into public.staff_members (tenant_id, user_id, display_name, title) values (p_tenant, auth.uid(), left(coalesce(v_name, '我'), 30), '')
  returning id into v_id;
  insert into public.booking_settings (tenant_id) values (p_tenant) on conflict do nothing;
  return v_id;
end $$;

-- =====================================================================
-- RLS
-- 讀：可以使用預約管理（角色＋商家授權）。預約本身：看全店，或只看自己的。
-- 寫：設定類需要「服務與班表設定」；預約只能經過上面的函式。
-- =====================================================================
alter table public.booking_settings     enable row level security;
alter table public.staff_members        enable row level security;
alter table public.booking_services     enable row level security;
alter table public.service_staff        enable row level security;
alter table public.service_rules        enable row level security;
alter table public.booking_resources    enable row level security;
alter table public.service_resources    enable row level security;
alter table public.business_hours       enable row level security;
alter table public.staff_shifts         enable row level security;
alter table public.staff_time_off       enable row level security;
alter table public.appointments         enable row level security;
alter table public.appointment_items    enable row level security;
alter table public.appointment_resources enable row level security;
alter table public.appointment_events   enable row level security;

do $$
declare t text;
begin
  foreach t in array array['booking_settings','staff_members','booking_services','service_staff','service_rules','booking_resources',
                           'service_resources','business_hours','staff_shifts','staff_time_off'] loop
    execute format('drop policy if exists booking_read on public.%I', t);
    execute format('create policy booking_read on public.%I for select to authenticated using (public.can_use_module(tenant_id, ''booking''))', t);
    execute format('drop policy if exists booking_setup_write on public.%I', t);
    execute format('create policy booking_setup_write on public.%I for all to authenticated
      using (public.can_use_module(tenant_id, ''booking'') and public.has_permission(tenant_id, ''booking.setup''))
      with check (public.can_use_module(tenant_id, ''booking'') and public.has_permission(tenant_id, ''booking.setup''))', t);
  end loop;
end $$;

drop policy if exists appointments_read on public.appointments;
create policy appointments_read on public.appointments for select to authenticated using (public.booking_can_staff(tenant_id, staff_id));
drop policy if exists appointment_items_read on public.appointment_items;
create policy appointment_items_read on public.appointment_items for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id and public.booking_can_staff(a.tenant_id, a.staff_id)));
drop policy if exists appointment_resources_read on public.appointment_resources;
create policy appointment_resources_read on public.appointment_resources for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id and public.booking_can_staff(a.tenant_id, a.staff_id)));
drop policy if exists appointment_events_read on public.appointment_events;
create policy appointment_events_read on public.appointment_events for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id and public.booking_can_staff(a.tenant_id, a.staff_id)));

-- 顧客：沒開「客戶」模組的美業商家，預約時也要能看到顧客姓名電話。
--   看全店預約的人：看得到全部顧客；只看自己的人：只看得到自己預約裡的顧客。
drop policy if exists customers_read_for_booking on public.customers;
create policy customers_read_for_booking on public.customers for select to authenticated
  -- 只放行「有預約」的顧客：沒開顧客管理的商家，不會因為開了預約就看到整份名單
  using (public.can_use_module(tenant_id, 'booking') and exists (
    select 1 from public.appointments a where a.customer_id = customers.id and a.tenant_id = customers.tenant_id
      and (public.has_permission(customers.tenant_id, 'booking.all') or a.staff_id = any(public.my_staff_ids(customers.tenant_id)))));

-- 資料表存取權限
grant all on public.booking_settings, public.staff_members, public.booking_services, public.service_staff, public.service_rules,
  public.booking_resources, public.service_resources, public.business_hours, public.staff_shifts, public.staff_time_off,
  public.appointments, public.appointment_items, public.appointment_resources, public.appointment_events to service_role;
grant usage, select on all sequences in schema public to service_role;
grant select, insert, update, delete on public.booking_settings, public.staff_members, public.booking_services, public.service_staff,
  public.service_rules, public.booking_resources, public.service_resources, public.business_hours, public.staff_shifts,
  public.staff_time_off to authenticated;
revoke delete on public.booking_settings, public.staff_members, public.booking_services, public.booking_resources from authenticated;  -- 只能封存
-- 預約：登入者只能讀，而且讀不到金額欄位（金額經 appointment_amounts）
revoke all on public.appointments, public.appointment_items from authenticated;
grant select (id, tenant_id, code, customer_id, staff_id, starts_at, ends_at, block_end, party_size, status, note, source_channel,
  source_link_id, created_by_type, customer_match, cancel_reason, cancelled_by, created_by, created_at, updated_at) on public.appointments to authenticated;
grant select (id, tenant_id, appointment_id, service_id, name, duration_min, buffer_min, is_addon, sort_order) on public.appointment_items to authenticated;
grant select on public.appointment_resources, public.appointment_events to authenticated;

revoke execute on function public.my_staff_ids(uuid), public.booking_can_staff(uuid, uuid),
  public.booking_slots(uuid, date, uuid[], uuid, uuid),
  public.book_appointment(uuid, uuid, text, text, uuid, timestamptz, uuid[], text, text, text, boolean),
  public.reschedule_appointment(uuid, uuid, timestamptz), public.set_appointment_status(uuid, text, text),
  public.appointment_amounts(uuid, uuid[]), public.ensure_booking_staff(uuid) from anon, public;
grant execute on function public.my_staff_ids(uuid), public.booking_can_staff(uuid, uuid),
  public.booking_slots(uuid, date, uuid[], uuid, uuid),
  public.book_appointment(uuid, uuid, text, text, uuid, timestamptz, uuid[], text, text, text, boolean),
  public.reschedule_appointment(uuid, uuid, timestamptz), public.set_appointment_status(uuid, text, text),
  public.appointment_amounts(uuid, uuid[]), public.ensure_booking_staff(uuid) to authenticated, service_role;
