-- =====================================================================
-- 公司費用與訂閱：跟均祐企業 expenses.py／allocate.py 同一套規則
-- 搬遷均祐企業 2026-12-12
--
--   * 一筆付款一列；有明細時，明細加總「必須」等於總額（防止 33,325＋6,665＝39,990 被加成 79,980）
--   * 廣告廠商抽成：付出去的錢 ÷ 1.2＝實際媒體費，差額＝廠商服務費（用整數算，兩個加起來一定等於總額）
--   * 儲值不算費用（用掉的才算）；預計扣款、假設金額不算進當月費用，也不拿去分攤
--   * 歸屬：公司自己用（預設）／歸某一個案件／多案共用（按當月服務天數攤，最大餘數法，一分不差）
--   * 記錯了用「作廢」，不刪除
--   * 金額一律整數（分）；需要「合作夥伴與分潤設定」權限（預設只有老闆）
-- =====================================================================

create table public.company_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  name        text not null check (char_length(trim(name)) between 1 and 60),
  vendor      text not null default '' check (char_length(vendor) <= 60),
  amount      bigint check (amount is null or amount > 0),              -- 每期金額（分）；不知道就空白
  cycle       text not null default 'monthly' check (cycle in ('monthly','yearly')),
  charge_day  int check (charge_day is null or charge_day between 1 and 31),
  started_on  date,
  status      text not null default 'active' check (status in ('active','paused')),
  assumed     boolean not null default false,                           -- 金額是假設的（還沒確認）
  note        text not null default '' check (char_length(note) <= 500),
  legacy_ref  text not null default '' check (char_length(legacy_ref) <= 100),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index company_subscriptions_legacy on public.company_subscriptions(tenant_id, legacy_ref) where legacy_ref <> '';
create trigger company_subscriptions_touch before update on public.company_subscriptions for each row execute function public.touch_updated_at();

create table public.company_expenses (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  kind            text not null check (kind in ('ad','subscription','topup','other')),   -- 廣告／訂閱／儲值／其他
  vendor          text not null default '' check (char_length(vendor) <= 60),
  paid_on         date not null,
  amount          bigint not null check (amount > 0),
  status          text not null default 'paid' check (status in ('paid','expected','void')),
  allocation      text not null default 'company' check (allocation in ('company','case','shared')),
  order_id        uuid,
  subscription_id uuid,
  assumed         boolean not null default false,
  note            text not null default '' check (char_length(note) <= 500),
  legacy_ref      text not null default '' check (char_length(legacy_ref) <= 100),
  recorded_by     uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, id),
  check ((allocation = 'case') = (order_id is not null)),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id),
  foreign key (tenant_id, subscription_id) references public.company_subscriptions(tenant_id, id) on delete set null (subscription_id)
);
create unique index company_expenses_legacy on public.company_expenses(tenant_id, legacy_ref) where legacy_ref <> '';
create index company_expenses_month on public.company_expenses(tenant_id, paid_on);
create trigger company_expenses_touch before update on public.company_expenses for each row execute function public.touch_updated_at();

create table public.company_expense_items (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  expense_id  uuid not null,
  label       text not null check (char_length(trim(label)) between 1 and 40),
  amount      bigint not null check (amount >= 0),
  note        text not null default '' check (char_length(note) <= 200),
  sort_order  int not null default 0,
  foreign key (tenant_id, expense_id) references public.company_expenses(tenant_id, id) on delete cascade
);
create index company_expense_items_expense on public.company_expense_items(expense_id);

-- 廣告廠商抽成：總額 ÷ 1.2（四捨五入到分）＝媒體費，差額＝服務費
create or replace function public.vendor_cut(p_total bigint)
returns table (media bigint, fee bigint) language sql immutable as $$
  select m, p_total - m from (select (p_total * 10 + 6) / 12 as m) x
$$;

-- 新增一筆支出（含明細）：明細加總必須等於總額，不然整筆不寫入
create or replace function public.add_company_expense(p_tenant uuid, p_kind text, p_vendor text, p_paid_on date, p_amount bigint,
  p_status text default 'paid', p_allocation text default 'company', p_order uuid default null, p_subscription uuid default null,
  p_note text default '', p_items jsonb default '[]'::jsonb, p_vendor_cut boolean default false, p_assumed boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_sum bigint := 0; v_item jsonb; v_i int := 0; v_items jsonb := coalesce(p_items, '[]'::jsonb); c record;
begin
  if not (public.can_use_module(p_tenant, 'order') and public.has_permission(p_tenant, 'revenue.manage')) then
    raise exception '沒有權限' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000000 then raise exception '請填大於 0 的金額'; end if;
  if p_paid_on is null then raise exception '請選日期'; end if;
  if p_allocation = 'case' and p_order is null then raise exception '選了「歸某一個案件」就要指定是哪一案'; end if;
  if p_kind = 'ad' and p_vendor_cut and jsonb_array_length(v_items) = 0 then
    select * into c from public.vendor_cut(p_amount);
    v_items := jsonb_build_array(jsonb_build_object('label', '實際媒體費', 'amount', c.media, 'note', '總額 ÷ 1.2，依廠商計算方式'),
                                 jsonb_build_object('label', '廠商服務費', 'amount', c.fee, 'note', ''));
  end if;
  if jsonb_array_length(v_items) > 20 then raise exception '明細最多 20 項'; end if;
  for v_item in select * from jsonb_array_elements(v_items) loop
    if (v_item ->> 'amount') is null or (v_item ->> 'amount')::bigint < 0 then raise exception '明細「%」沒有填金額', coalesce(v_item ->> 'label', ''); end if;
    v_sum := v_sum + (v_item ->> 'amount')::bigint;
  end loop;
  if jsonb_array_length(v_items) > 0 and v_sum <> p_amount then
    raise exception '明細加起來是 %，跟總額 % 對不起來。同一筆付款的明細相加必須等於總額，否則這筆錢會被算兩次。', v_sum / 100.0, p_amount / 100.0;
  end if;
  insert into public.company_expenses (tenant_id, kind, vendor, paid_on, amount, status, allocation, order_id, subscription_id, assumed, note, recorded_by)
  values (p_tenant, p_kind, left(coalesce(trim(p_vendor), ''), 60), p_paid_on, p_amount, p_status, p_allocation,
          case when p_allocation = 'case' then p_order end, p_subscription, coalesce(p_assumed, false), left(coalesce(p_note, ''), 500), auth.uid())
  returning id into v_id;
  for v_item in select * from jsonb_array_elements(v_items) loop
    v_i := v_i + 1;
    insert into public.company_expense_items (tenant_id, expense_id, label, amount, note, sort_order)
    values (p_tenant, v_id, left(trim(v_item ->> 'label'), 40), (v_item ->> 'amount')::bigint, left(coalesce(v_item ->> 'note', ''), 200), v_i);
  end loop;
  return v_id;
end $$;

-- 一個月的經營數字：收入（確認入帳）、案件成本、公司費用（已付、不含儲值、不含作廢）
drop function if exists public.monthly_pnl(uuid, date);
create or replace function public.monthly_pnl(p_tenant uuid, p_month date)
returns table (income bigint, cost bigint, profit bigint, paid_orders int, new_orders int, company bigint)
language sql stable security definer set search_path = public as $$
  with m as (select date_trunc('month', p_month)::date as s, (date_trunc('month', p_month) + interval '1 month')::date as e),
  inc as (select coalesce(sum(p.amount), 0)::bigint v from public.payments p, m
          where p.tenant_id = p_tenant and p.status = 'confirmed' and (p.confirmed_at at time zone 'Asia/Taipei')::date >= m.s and (p.confirmed_at at time zone 'Asia/Taipei')::date < m.e),
  cst as (select coalesce(sum(c.amount), 0)::bigint v from public.order_costs c, m
          where c.tenant_id = p_tenant and c.status = 'active' and c.spent_on >= m.s and c.spent_on < m.e),
  cmp as (select coalesce(sum(x.amount), 0)::bigint v from public.company_expenses x, m
          where x.tenant_id = p_tenant and x.status = 'paid' and x.kind <> 'topup' and x.paid_on >= m.s and x.paid_on < m.e)
  select inc.v, cst.v, inc.v - cst.v - cmp.v,
    (select count(*)::int from public.orders o, m where o.tenant_id = p_tenant and (o.paid_at at time zone 'Asia/Taipei')::date >= m.s and (o.paid_at at time zone 'Asia/Taipei')::date < m.e),
    (select count(*)::int from public.orders o, m where o.tenant_id = p_tenant and o.status <> 'cancelled' and coalesce(o.signed_on, (o.created_at at time zone 'Asia/Taipei')::date) >= m.s and coalesce(o.signed_on, (o.created_at at time zone 'Asia/Taipei')::date) < m.e),
    cmp.v
  from inc, cst, cmp
  where public.can_use_module(p_tenant, 'order') and public.has_permission(p_tenant, 'revenue.manage')
$$;

alter table public.company_subscriptions enable row level security;
alter table public.company_expenses      enable row level security;
alter table public.company_expense_items enable row level security;

create policy company_subs_read on public.company_subscriptions for select to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));
create policy company_subs_insert on public.company_subscriptions for insert to authenticated
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage') and created_by = auth.uid());
create policy company_subs_update on public.company_subscriptions for update to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'))
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));
create policy company_exp_read on public.company_expenses for select to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));
create policy company_exp_update on public.company_expenses for update to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'))
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));
create policy company_items_read on public.company_expense_items for select to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));

revoke all on public.company_subscriptions, public.company_expenses, public.company_expense_items from anon, authenticated;
grant all on public.company_subscriptions, public.company_expenses, public.company_expense_items to service_role;
grant select on public.company_subscriptions, public.company_expenses, public.company_expense_items to authenticated;
grant insert (tenant_id, name, vendor, amount, cycle, charge_day, started_on, status, assumed, note, created_by) on public.company_subscriptions to authenticated;
grant update (name, vendor, amount, cycle, charge_day, status, assumed, note) on public.company_subscriptions to authenticated;
-- 支出只能用 add_company_expense 新增（明細檢查在那裡）；之後只能改狀態、歸屬、備註
grant update (status, allocation, order_id, note, paid_on) on public.company_expenses to authenticated;

revoke execute on function public.add_company_expense(uuid, text, text, date, bigint, text, text, uuid, uuid, text, jsonb, boolean, boolean) from anon, public;
grant execute on function public.add_company_expense(uuid, text, text, date, bigint, text, text, uuid, uuid, text, jsonb, boolean, boolean) to authenticated, service_role;
revoke execute on function public.monthly_pnl(uuid, date) from anon, public;
grant execute on function public.monthly_pnl(uuid, date) to authenticated, service_role;
grant execute on function public.vendor_cut(bigint) to authenticated, service_role;
