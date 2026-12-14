-- =====================================================================
-- 美業 B2：顧客線上預約頁、預約來源連結、受保護的查詢／改期／取消、預約通知紀錄
--
--   * 公開頁不需要登入。網址只帶「不可猜的連結代碼」，不含商家編號、顧客資料或權杖。
--   * 公開函式只回傳這家商家「開放線上預約」的服務與人員、以及可約時段；不透露既有顧客、其他預約內容。
--   * 顧客送出時伺服器重算空檔，兩個人搶同一格只有一筆成功（共用 B1 的 _booking_create）。
--   * 每個連結記錄管道、活動、作品；預約記下從哪個連結進來。沒有連結（店內代約）就是店內來源。
--   * 點開連結只算次數（不存個資）；開頁不代表保留名額。
--   * 顧客查詢／改期／取消用另一個隨機權杖，資料庫只存雜湊。
-- =====================================================================

create table if not exists public.booking_links (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  code           text not null unique default lower(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
  label          text not null check (char_length(trim(label)) between 1 and 60),       -- 例：IG 短影音｜短甲選色
  channel        text not null default 'direct' check (channel in ('direct','instagram','facebook','threads','line','website','google','ad','other')),
  campaign       text not null default '' check (char_length(campaign) <= 60),          -- 活動
  content_title  text not null default '' check (char_length(content_title) <= 80),     -- 作品／貼文名稱
  content_url    text not null default '' check (char_length(content_url) <= 300),
  service_ids    uuid[] not null default '{}',                                          -- 點進來直接帶入的服務（同款）
  staff_id       uuid,
  opens          bigint not null default 0,                                             -- 開頁次數（不存個資，可能含預覽機器人）
  status         text not null default 'active' check (status in ('active','archived')),
  created_by     uuid references auth.users(id),
  created_at     timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, staff_id) references public.staff_members(tenant_id, id)
);
create index if not exists booking_links_tenant on public.booking_links(tenant_id, status, created_at desc);

alter table public.appointments drop constraint if exists appointments_source_link_fk;
alter table public.appointments add constraint appointments_source_link_fk
  foreign key (tenant_id, source_link_id) references public.booking_links(tenant_id, id);
alter table public.follow_up_tasks drop constraint if exists follow_up_tasks_source_link_fk;
alter table public.follow_up_tasks add constraint follow_up_tasks_source_link_fk
  foreign key (source_link_id) references public.booking_links(id) on delete set null;

-- 預約通知紀錄：店家站內待辦＋可用的 Email。失敗看得到，不假裝已送達。
create table if not exists public.booking_notifications (
  id             bigint generated always as identity primary key,
  tenant_id      uuid not null,
  appointment_id uuid not null,
  kind           text not null check (kind in ('created','rescheduled','cancelled')),
  audience       text not null check (audience in ('shop','customer')),
  channel        text not null check (channel in ('inbox','email')),
  status         text not null default 'pending' check (status in ('pending','sent','failed','skipped')),
  detail         text not null default '' check (char_length(detail) <= 300),
  read_at        timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, appointment_id) references public.appointments(tenant_id, id) on delete cascade
);
create index if not exists booking_notifications_tenant on public.booking_notifications(tenant_id, audience, status, created_at desc);

-- ---------------------------------------------------------------------
-- 內部：連結代碼 → 商家（只認有效連結、商家營運中、預約頁已開通且開放）
-- ---------------------------------------------------------------------
create or replace function public._booking_link(p_code text)
returns public.booking_links language sql stable security definer set search_path = public as $$
  select l.* from public.booking_links l
  join public.tenants t on t.id = l.tenant_id and t.status in ('trial','active')
  join public.booking_settings bs on bs.tenant_id = l.tenant_id and bs.public_enabled
  where l.code = lower(trim(p_code)) and l.status = 'active'
    and public.module_active(l.tenant_id, 'booking') and public.module_active(l.tenant_id, 'booking_page')
$$;
revoke execute on function public._booking_link(text) from anon, authenticated, public;

create or replace function public._booking_notify(p_appt uuid, p_kind text)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select ap.tenant_id, c.email into a from public.appointments ap join public.customers c on c.id = ap.customer_id where ap.id = p_appt;
  insert into public.booking_notifications (tenant_id, appointment_id, kind, audience, channel, status)
  values (a.tenant_id, p_appt, p_kind, 'shop', 'inbox', 'sent');
  insert into public.booking_notifications (tenant_id, appointment_id, kind, audience, channel, status, detail)
  values (a.tenant_id, p_appt, p_kind, 'customer', 'email',
          case when coalesce(a.email, '') = '' then 'skipped' else 'pending' end,
          case when coalesce(a.email, '') = '' then '顧客沒有留 Email' else '' end);
end $$;
revoke execute on function public._booking_notify(uuid, text) from anon, authenticated, public;

-- ---------------------------------------------------------------------
-- 公開：預約頁資料（開頁次數＋1）
-- ---------------------------------------------------------------------
drop function if exists public.public_booking_info(text);
-- p_count：只有第一次開頁算一次（顧客在頁面裡選服務、換日期不重複計算）
create or replace function public.public_booking_info(p_code text, p_count boolean default true)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare l public.booking_links; v jsonb;
begin
  l := public._booking_link(p_code);
  if l.id is null then return null; end if;
  if p_count then update public.booking_links set opens = opens + 1 where id = l.id; end if;
  select jsonb_build_object(
    'tenant', jsonb_build_object('name', t.name, 'address', bs.address, 'rules', bs.rules_text, 'timezone', t.timezone),
    'settings', jsonb_build_object('max_days_ahead', bs.max_days_ahead, 'min_notice_min', bs.min_notice_min,
                                   'change_cutoff_hours', bs.change_cutoff_hours, 'requires_confirm', bs.online_requires_confirm),
    'link', jsonb_build_object('channel', l.channel, 'content_title', l.content_title, 'service_ids', to_jsonb(l.service_ids), 'staff_id', l.staff_id),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'category', s.category, 'description', s.description,
        'duration_min', s.duration_min, 'buffer_min', s.buffer_min, 'price', s.price, 'is_addon', s.is_addon) order by s.is_addon, s.sort_order, s.name)
      from public.booking_services s where s.tenant_id = l.tenant_id and s.status = 'active' and s.online), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', sm.id, 'name', sm.display_name, 'title', sm.title) order by sm.sort_order, sm.display_name)
      from public.staff_members sm where sm.tenant_id = l.tenant_id and sm.status = 'active' and sm.accepts_online), '[]'::jsonb)
  ) into v
  from public.tenants t join public.booking_settings bs on bs.tenant_id = t.id where t.id = l.tenant_id;
  return v;
end $$;

-- 公開：可約時段（只用開放線上的服務與人員；最早＝現在＋提前時間；最晚＝可預約天數）
create or replace function public.public_booking_slots(p_code text, p_day date, p_services uuid[], p_staff uuid default null)
returns table (staff_id uuid, staff_name text, starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare l public.booking_links; bs record; v_today date;
begin
  l := public._booking_link(p_code);
  if l.id is null or p_services is null or cardinality(p_services) = 0 then return; end if;
  select b.*, t.timezone into bs from public.booking_settings b join public.tenants t on t.id = b.tenant_id where b.tenant_id = l.tenant_id;
  v_today := (now() at time zone bs.timezone)::date;
  if p_day < v_today or p_day > v_today + bs.max_days_ahead then return; end if;
  if exists (select 1 from unnest(p_services) x(id) where not exists (
      select 1 from public.booking_services s where s.id = x.id and s.tenant_id = l.tenant_id and s.status = 'active' and s.online)) then return; end if;
  return query
    select s.staff_id, sm.display_name, s.starts_at, s.ends_at
    from public._booking_slots(l.tenant_id, p_day, p_services, p_staff, null, now() + make_interval(mins => bs.min_notice_min)) s
    join public.staff_members sm on sm.id = s.staff_id and sm.accepts_online
    order by s.starts_at, sm.sort_order;
end $$;

-- 公開：送出預約。電話相同的既有顧客沿用原檔（顧客看不到任何差別），預約上標記「依電話對應」請店家核對。
create or replace function public.public_book(
  p_code text, p_name text, p_phone text, p_email text, p_services uuid[], p_staff uuid, p_starts_at timestamptz, p_note text, p_idem text
) returns jsonb language plpgsql volatile security definer set search_path = public, extensions as $$
declare l public.booking_links; bs record; v_phone text; v_customer uuid; v_match text := 'new'; v_staff uuid := p_staff;
        v_id uuid; v_token text; a record; v_existing boolean;
begin
  l := public._booking_link(p_code);
  if l.id is null then raise exception '這個預約連結已經失效，請聯絡店家' using errcode = 'P0002'; end if;
  select b.*, t.timezone into bs from public.booking_settings b join public.tenants t on t.id = b.tenant_id where b.tenant_id = l.tenant_id;
  if coalesce(trim(p_name), '') = '' or char_length(trim(p_name)) > 40 then raise exception '請填寫稱呼' using errcode = '22023'; end if;
  v_phone := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
  if char_length(v_phone) < 8 or char_length(v_phone) > 15 then raise exception '請填寫正確的手機號碼' using errcode = '22023'; end if;
  if coalesce(p_email, '') <> '' and p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email 格式不正確' using errcode = '22023'; end if;
  if p_idem is null or char_length(p_idem) < 8 then raise exception '請重新整理頁面再送出' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_services) x(id) where not exists (
      select 1 from public.booking_services s where s.id = x.id and s.tenant_id = l.tenant_id and s.status = 'active' and s.online)) then
    raise exception '服務項目已更新，請重新選擇' using errcode = 'P0001';
  end if;
  if (p_starts_at at time zone bs.timezone)::date > (now() at time zone bs.timezone)::date + bs.max_days_ahead then
    raise exception '超過可預約的日期範圍' using errcode = 'P0001';
  end if;

  v_existing := exists (select 1 from public.appointments where tenant_id = l.tenant_id and idempotency_key = p_idem);
  if not v_existing then
    -- 防洗單：同一支電話 24 小時內最多 3 筆線上預約
    if (select count(*) from public.appointments ap join public.customers c on c.id = ap.customer_id
        where ap.tenant_id = l.tenant_id and ap.created_by_type = 'customer' and ap.created_at > now() - interval '24 hours'
          and regexp_replace(c.phone, '[^0-9+]', '', 'g') = v_phone) >= 3 then
      raise exception '這支電話今天已經預約多次，請直接聯絡店家' using errcode = 'P0001';
    end if;
    -- 最快可約：沒有指定人時，選這個時間第一位有空的人
    if v_staff is null then
      select s.staff_id into v_staff from public._booking_slots(l.tenant_id, (p_starts_at at time zone bs.timezone)::date, p_services, null, null,
        now() + make_interval(mins => bs.min_notice_min)) s join public.staff_members sm on sm.id = s.staff_id and sm.accepts_online
       where s.starts_at = p_starts_at limit 1;
      if v_staff is null then raise exception '這個時段剛被預約走了，請選其他時間' using errcode = 'P0001'; end if;
    elsif not exists (select 1 from public.staff_members where id = v_staff and tenant_id = l.tenant_id and status = 'active' and accepts_online) then
      raise exception '這位服務人員目前不開放線上預約' using errcode = 'P0001';
    end if;
    select id into v_customer from public.customers
     where tenant_id = l.tenant_id and status = 'active' and regexp_replace(phone, '[^0-9+]', '', 'g') = v_phone order by created_at limit 1;
    if v_customer is not null then
      v_match := 'phone';
    else
      insert into public.customers (tenant_id, name, phone, email, source)
      values (l.tenant_id, left(trim(p_name), 80), v_phone, left(coalesce(trim(p_email), ''), 120), left('線上預約｜' || l.label, 40))
      returning id into v_customer;
    end if;
  end if;

  v_id := public._booking_create(l.tenant_id, coalesce(v_customer, (select customer_id from public.appointments where tenant_id = l.tenant_id and idempotency_key = p_idem)),
    coalesce(v_staff, (select staff_id from public.appointments where tenant_id = l.tenant_id and idempotency_key = p_idem)),
    p_starts_at, p_services, p_note, p_idem, case when l.channel = 'direct' then 'link' else l.channel end, 'customer',
    case when bs.online_requires_confirm then 'pending' else 'booked' end, v_match, now() + make_interval(mins => bs.min_notice_min), null, l.id);

  -- 權杖：每次（含斷線重送）發一組新的，只存雜湊；舊的那組顧客從沒收到過
  v_token := encode(gen_random_bytes(24), 'hex');
  update public.appointments set manage_token_hash = encode(digest(v_token, 'sha256'), 'hex') where id = v_id;
  if not exists (select 1 from public.appointment_events where appointment_id = v_id) then
    perform public._booking_log(v_id, 'created', '線上預約 ' || (select code from public.appointments where id = v_id) || '：'
      || public._booking_when(l.tenant_id, p_starts_at) || '（來源：' || l.label || '）', 'customer');
    perform public._booking_notify(v_id, 'created');
  end if;
  select ap.code, ap.status, ap.starts_at, ap.ends_at, sm.display_name as staff_name, ap.total_amount into a
    from public.appointments ap join public.staff_members sm on sm.id = ap.staff_id where ap.id = v_id;
  return jsonb_build_object('code', a.code, 'status', a.status, 'starts_at', a.starts_at, 'ends_at', a.ends_at,
    'staff_name', a.staff_name, 'total', a.total_amount, 'token', v_token);
end $$;

-- 公開：用權杖查詢自己的預約
create or replace function public._booking_by_token(p_token text)
returns public.appointments language sql stable security definer set search_path = public, extensions as $$
  select * from public.appointments where manage_token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex') and char_length(coalesce(p_token, '')) = 48
$$;
revoke execute on function public._booking_by_token(text) from anon, authenticated, public;

create or replace function public.public_appointment(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.appointments; v jsonb;
begin
  a := public._booking_by_token(p_token);
  if a.id is null then return null; end if;
  select jsonb_build_object('code', a.code, 'status', a.status, 'starts_at', a.starts_at, 'ends_at', a.ends_at, 'total', a.total_amount,
    'staff_id', a.staff_id, 'staff_name', sm.display_name, 'tenant_name', t.name, 'address', bs.address, 'rules', bs.rules_text,
    'timezone', t.timezone,
    'can_change', a.status in ('pending','booked') and a.starts_at - make_interval(hours => bs.change_cutoff_hours) > now(),
    'change_cutoff_hours', bs.change_cutoff_hours, 'contact_phone', coalesce(t.contact_phone, ''),
    'link_code', (select code from public.booking_links where id = a.source_link_id and status = 'active'),
    'items', (select jsonb_agg(jsonb_build_object('service_id', i.service_id, 'name', i.name, 'duration_min', i.duration_min, 'price', i.price, 'is_addon', i.is_addon) order by i.sort_order)
              from public.appointment_items i where i.appointment_id = a.id))
  into v from public.staff_members sm, public.tenants t, public.booking_settings bs
  where sm.id = a.staff_id and t.id = a.tenant_id and bs.tenant_id = a.tenant_id;
  return v;
end $$;

-- 公開：改期時查空檔（用權杖，不需要原本的連結；排除自己這筆）
create or replace function public.public_manage_slots(p_token text, p_day date, p_staff uuid default null)
returns table (staff_id uuid, staff_name text, starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare a public.appointments; bs record; v_items uuid[]; v_today date;
begin
  a := public._booking_by_token(p_token);
  if a.id is null or a.status not in ('pending','booked') then return; end if;
  select b.*, t.timezone into bs from public.booking_settings b join public.tenants t on t.id = b.tenant_id where b.tenant_id = a.tenant_id;
  v_today := (now() at time zone bs.timezone)::date;
  if p_day < v_today or p_day > v_today + bs.max_days_ahead then return; end if;
  select array_agg(service_id) into v_items from public.appointment_items where appointment_id = a.id and service_id is not null;
  return query
    select s.staff_id, sm.display_name, s.starts_at, s.ends_at
    from public._booking_slots(a.tenant_id, p_day, v_items, p_staff, a.id, now() + make_interval(mins => bs.min_notice_min)) s
    join public.staff_members sm on sm.id = s.staff_id and sm.accepts_online
    order by s.starts_at, sm.sort_order;
end $$;

create or replace function public._booking_public_guard(a public.appointments)
returns void language plpgsql stable security definer set search_path = public as $$
declare v_cut int;
begin
  if a.id is null then raise exception '找不到這筆預約' using errcode = 'P0002'; end if;
  select change_cutoff_hours into v_cut from public.booking_settings where tenant_id = a.tenant_id;
  if a.status not in ('pending','booked') then raise exception '這筆預約已經不能變更' using errcode = 'P0001'; end if;
  if a.starts_at - make_interval(hours => coalesce(v_cut, 24)) <= now() then
    raise exception '已超過線上改期／取消的期限（開始前 % 小時），請直接聯絡店家', coalesce(v_cut, 24) using errcode = 'P0001';
  end if;
end $$;
revoke execute on function public._booking_public_guard(public.appointments) from anon, authenticated, public;

create or replace function public.public_cancel(p_token text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare a public.appointments;
begin
  a := public._booking_by_token(p_token);
  perform public._booking_public_guard(a);
  update public.appointments set status = 'cancelled', cancelled_by = 'customer', cancel_reason = '顧客線上取消' where id = a.id;
  perform public._booking_log(a.id, 'cancelled', '顧客線上取消 ' || a.code || '（時段已釋出）', 'customer');
  perform public._booking_notify(a.id, 'cancelled');
end $$;

-- 改期：只能在原服務人員或其他開放線上的人之間換；新時段成功才釋出舊時段
create or replace function public.public_reschedule(p_token text, p_starts_at timestamptz, p_staff uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = public, extensions as $$
declare a public.appointments; v_staff uuid; v_items uuid[]; v_slot record; bs record;
begin
  a := public._booking_by_token(p_token);
  perform public._booking_public_guard(a);
  select b.*, t.timezone into bs from public.booking_settings b join public.tenants t on t.id = b.tenant_id where b.tenant_id = a.tenant_id;
  v_staff := coalesce(p_staff, a.staff_id);
  if not exists (select 1 from public.staff_members where id = v_staff and tenant_id = a.tenant_id and status = 'active' and accepts_online) then
    raise exception '這位服務人員目前不開放線上預約' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:' || a.tenant_id::text, 0));
  select array_agg(service_id) into v_items from public.appointment_items where appointment_id = a.id and service_id is not null;
  select * into v_slot from public._booking_slots(a.tenant_id, (p_starts_at at time zone bs.timezone)::date, v_items, v_staff, a.id,
    now() + make_interval(mins => bs.min_notice_min)) s where s.starts_at = p_starts_at limit 1;
  if v_slot is null then raise exception '新的時段沒有空檔，原預約保留不變' using errcode = 'P0001'; end if;
  begin
    update public.appointments set staff_id = v_staff, starts_at = v_slot.starts_at, ends_at = v_slot.ends_at, block_end = v_slot.block_end where id = a.id;
  exception when exclusion_violation then
    raise exception '新的時段剛被預約走了，原預約保留不變' using errcode = 'P0001';
  end;
  perform public._booking_log(a.id, 'rescheduled', '顧客線上改期 ' || a.code || '：' || public._booking_when(a.tenant_id, a.starts_at) || ' → '
    || public._booking_when(a.tenant_id, v_slot.starts_at), 'customer');
  perform public._booking_notify(a.id, 'rescheduled');
  return jsonb_build_object('starts_at', v_slot.starts_at);
end $$;

-- 店內改期、取消也記一筆店家通知（顧客 Email 由伺服器寄送後更新狀態）
create or replace function public.trg_appointments_staff_notify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return null; end if;   -- 顧客公開操作已經自己記過
  if new.status = 'cancelled' and old.status <> 'cancelled' then perform public._booking_notify(new.id, 'cancelled');
  elsif new.starts_at <> old.starts_at or new.staff_id <> old.staff_id then perform public._booking_notify(new.id, 'rescheduled');
  end if;
  return null;
end $$;
drop trigger if exists appointments_staff_notify on public.appointments;
create trigger appointments_staff_notify after update of status, starts_at, staff_id on public.appointments
  for each row execute function public.trg_appointments_staff_notify();

-- =====================================================================
-- RLS 與權限
-- =====================================================================
alter table public.booking_links enable row level security;
alter table public.booking_notifications enable row level security;

drop policy if exists booking_links_read on public.booking_links;
create policy booking_links_read on public.booking_links for select to authenticated
  using (public.can_use_module(tenant_id, 'booking_page'));
drop policy if exists booking_links_write on public.booking_links;
create policy booking_links_write on public.booking_links for all to authenticated
  using (public.can_use_module(tenant_id, 'booking_page') and public.has_permission(tenant_id, 'booking.setup'))
  with check (public.can_use_module(tenant_id, 'booking_page') and public.has_permission(tenant_id, 'booking.setup'));

drop policy if exists booking_notifications_read on public.booking_notifications;
create policy booking_notifications_read on public.booking_notifications for select to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id and public.booking_can_staff(a.tenant_id, a.staff_id)));
drop policy if exists booking_notifications_mark on public.booking_notifications;
create policy booking_notifications_mark on public.booking_notifications for update to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_id and public.booking_can_staff(a.tenant_id, a.staff_id)));

grant all on public.booking_links, public.booking_notifications to service_role;
grant usage, select on all sequences in schema public to service_role;
grant select, insert on public.booking_links to authenticated;
grant update (label, channel, campaign, content_title, content_url, service_ids, staff_id, status) on public.booking_links to authenticated;
grant select on public.booking_notifications to authenticated;
grant update (read_at) on public.booking_notifications to authenticated;

revoke execute on function public.public_booking_info(text, boolean), public.public_manage_slots(text, date, uuid), public.public_booking_slots(text, date, uuid[], uuid),
  public.public_book(text, text, text, text, uuid[], uuid, timestamptz, text, text), public.public_appointment(text),
  public.public_cancel(text), public.public_reschedule(text, timestamptz, uuid) from public;
grant execute on function public.public_booking_info(text, boolean), public.public_manage_slots(text, date, uuid), public.public_booking_slots(text, date, uuid[], uuid),
  public.public_book(text, text, text, text, uuid[], uuid, timestamptz, text, text), public.public_appointment(text),
  public.public_cancel(text), public.public_reschedule(text, timestamptz, uuid) to anon, authenticated, service_role;
