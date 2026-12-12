-- =====================================================================
-- 第二階段 2-3：報價 → 訂單 → 收款
--   * 報價明細在加入時就複製當下的商品名稱、內容、價格、優惠、組合拆帳、分潤規則、會開通的功能（快照）。
--   * 報價轉訂單時，把報價明細原樣複製成訂單明細。之後改價、改分潤都不影響舊報價與舊訂單（CLAUDE.md 第 5 條）。
--   * 收款先做「手動登記＋確認」；線上金流在第 5／9 階段。確認收款後資料庫自動更新訂單的已收金額與狀態。
--   * 報價、訂單、收款都會自動寫進客戶時間軸。
--   * 報價與案件都有「來源」與「建立者類型」欄位，給第 8 階段 AI 智慧銷售使用（D-025 預留）。
-- =====================================================================

update public.modules set name = '報價與案件', description = '報價單、訂單、收款紀錄、交付期限（第二階段）。' where key = 'order';
update public.permissions set name = '使用報價與案件' where key = 'module.order';

insert into public.permissions (key, name, description) values
  ('payment.confirm', '確認收款', '把收款紀錄標記為「已確認入帳」（預設老闆、店長）')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_key)
select r.id, 'payment.confirm' from public.roles r where r.tenant_id is null and r.key in ('owner','manager')
on conflict do nothing;

-- 商品資料：開了「報價與案件」的人也要讀得到商品、價格、優惠才能報價（只讀）
create policy products_read_for_order on public.products for select to authenticated using (public.can_use_module(tenant_id, 'order'));
create policy price_plans_read_for_order on public.price_plans for select to authenticated using (public.can_use_module(tenant_id, 'order'));
create policy promotions_read_for_order on public.promotions for select to authenticated using (public.can_use_module(tenant_id, 'order'));
create policy customers_read_for_order on public.customers for select to authenticated using (public.can_use_module(tenant_id, 'order'));

-- 對外編號：Q-20261212-AB12CD／O-20261212-AB12CD
create or replace function public.public_code(p_prefix text)
returns text language sql volatile as $$
  select p_prefix || '-' || to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6))
$$;

-- ---------------------------------------------------------------------
-- 報價單
-- ---------------------------------------------------------------------
create table public.quotes (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  code             text not null unique default public.public_code('Q'),
  customer_id      uuid not null,
  title            text not null default '' check (char_length(title) <= 80),
  status           text not null default 'draft' check (status in ('draft','sent','accepted','rejected','cancelled')),
  valid_until      date,
  source           text not null default 'manual' check (char_length(source) between 1 and 30),   -- manual／line／instagram／website…
  created_by_type  text not null default 'staff' check (created_by_type in ('staff','customer','ai')),
  currency         text not null default 'TWD',
  list_total       bigint not null default 0,   -- 原價合計（分）
  discount_total   bigint not null default 0,   -- 優惠合計（分）
  total            bigint not null default 0,   -- 應收合計（分）
  note             text not null default '' check (char_length(note) <= 2000),
  order_id         uuid,
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id)
);
create index quotes_tenant on public.quotes(tenant_id, status, created_at desc);
create index quotes_customer on public.quotes(tenant_id, customer_id);
create trigger quotes_touch before update on public.quotes for each row execute function public.touch_updated_at();

-- 報價／訂單明細共用欄位（快照）
--   allocations：拆帳與分潤快照 [{product_id, name, amount, shares:[{partner_id, partner_name, share_type, value}]}]
--                組合商品依「拆帳金額」比例分到各子商品；有優惠時等比例縮小，加總一定等於這一行的金額
create table public.quote_items (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  quote_id         uuid not null,
  product_id       uuid,
  price_plan_id    uuid,
  name             text not null,
  description      text not null default '',
  kind             text not null default 'single',
  billing          text not null,
  service_months   int,
  gift_days        int not null default 0,
  trial_days       int not null default 0,
  quantity         int not null default 1 check (quantity between 1 and 999),
  unit_amount      bigint not null check (unit_amount >= 0),        -- 原價單價（分）
  discount_amount  bigint not null default 0 check (discount_amount >= 0),  -- 這一行的優惠（分）
  promotion_name   text,
  line_total       bigint not null check (line_total >= 0),
  allocations      jsonb not null default '[]'::jsonb,
  modules          text[] not null default '{}',                    -- 成交後會開通的功能（只有我們公司的商品會有）
  sort_order       int not null default 0,
  created_at       timestamptz not null default now(),
  foreign key (tenant_id, quote_id) references public.quotes(tenant_id, id) on delete cascade
);
create index quote_items_quote on public.quote_items(tenant_id, quote_id);

-- ---------------------------------------------------------------------
-- 訂單
-- ---------------------------------------------------------------------
create table public.orders (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  code             text not null unique default public.public_code('O'),
  customer_id      uuid not null,
  quote_id         uuid,
  buyer_tenant_id  uuid references public.tenants(id),   -- 我們公司賣系統給商家時：要開通功能的商家（2-4 使用）
  status           text not null default 'pending' check (status in ('pending','partial','paid','cancelled')),
  source           text not null default 'manual' check (char_length(source) between 1 and 30),
  created_by_type  text not null default 'staff' check (created_by_type in ('staff','customer','ai')),
  currency         text not null default 'TWD',
  list_total       bigint not null default 0,
  discount_total   bigint not null default 0,
  total            bigint not null default 0,
  paid_total       bigint not null default 0,      -- 已確認入帳（分），由資料庫自動計算
  service_start    date,                            -- 服務開始日（期限、到期日從這天算）
  due_on           date,                            -- 交付期限
  paid_at          timestamptz,
  note             text not null default '' check (char_length(note) <= 2000),
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id),
  foreign key (tenant_id, quote_id) references public.quotes(tenant_id, id)
);
create index orders_tenant on public.orders(tenant_id, status, created_at desc);
create index orders_customer on public.orders(tenant_id, customer_id);
create unique index orders_one_per_quote on public.orders(quote_id) where quote_id is not null;
create trigger orders_touch before update on public.orders for each row execute function public.touch_updated_at();

alter table public.quotes add constraint quotes_order_fk foreign key (tenant_id, order_id) references public.orders(tenant_id, id);

create table public.order_items (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  order_id         uuid not null,
  product_id       uuid,
  price_plan_id    uuid,
  name             text not null,
  description      text not null default '',
  kind             text not null default 'single',
  billing          text not null,
  service_months   int,
  gift_days        int not null default 0,
  trial_days       int not null default 0,
  quantity         int not null default 1,
  unit_amount      bigint not null,
  discount_amount  bigint not null default 0,
  promotion_name   text,
  line_total       bigint not null,
  allocations      jsonb not null default '[]'::jsonb,
  modules          text[] not null default '{}',
  sort_order       int not null default 0,
  created_at       timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index order_items_order on public.order_items(tenant_id, order_id);

-- ---------------------------------------------------------------------
-- 收款紀錄
-- ---------------------------------------------------------------------
create table public.payments (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  order_id       uuid not null,
  kind           text not null default 'full' check (kind in ('deposit','final','full','other')),
  method         text not null default 'transfer' check (method in ('transfer','cash','card','other')),
  amount         bigint not null check (amount > 0),
  status         text not null default 'pending' check (status in ('pending','confirmed','rejected')),
  account_last5  text check (account_last5 is null or account_last5 ~ '^[0-9]{5}$'),   -- 匯款帳號後五碼
  paid_on        date,
  note           text not null default '' check (char_length(note) <= 500),
  recorded_by    uuid references auth.users(id),
  confirmed_by   uuid references auth.users(id),
  confirmed_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id)
);
create index payments_order on public.payments(tenant_id, order_id);
create trigger payments_touch before update on public.payments for each row execute function public.touch_updated_at();

-- =====================================================================
-- 快照計算（資料庫內完成，確保報價當下的價格、優惠、拆帳、分潤被完整記下）
-- security invoker：以使用者身分執行，RLS 照樣把關
-- =====================================================================

-- 最划算的一個優惠（不疊加）；與 src/lib/pricing.ts 的 bestPromotion 規則相同
create or replace function public.best_discount(p_tenant uuid, p_product uuid, p_amount bigint, p_day date)
returns table (discount bigint, promotion_name text) language sql stable as $$
  select (p_amount - greatest(0, least(p_amount,
            case pr.kind when 'percent' then p_amount - round(p_amount * pr.value / 10000.0)::bigint
                         when 'amount' then p_amount - pr.value
                         else pr.value end)))::bigint as discount,
         pr.name
  from public.promotions pr
  where pr.tenant_id = p_tenant and pr.status = 'active'
    and (pr.product_id is null or pr.product_id = p_product)
    and (pr.starts_on is null or pr.starts_on <= p_day)
    and (pr.ends_on is null or pr.ends_on >= p_day)
  order by 1 desc, pr.created_at
  limit 1
$$;

-- 某商品在某天有效的分潤規則（快照用）
create or replace function public.share_snapshot(p_tenant uuid, p_product uuid, p_day date)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('partner_id', r.partner_id, 'partner_name', pa.name, 'share_type', r.share_type, 'value', r.value) order by pa.name), '[]'::jsonb)
  from public.revenue_share_rules r join public.partners pa on pa.id = r.partner_id
  where r.tenant_id = p_tenant and r.product_id = p_product
    and r.effective_from <= p_day and (r.effective_to is null or r.effective_to >= p_day)
$$;
-- 分潤快照只在伺服器函式內使用；登入者不能直接呼叫（店長不應看到分潤）
revoke execute on function public.share_snapshot(uuid, uuid, date) from anon, authenticated, public;

create or replace function public.add_quote_item(p_quote uuid, p_plan uuid, p_quantity int default 1)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  q record; pl record; pr record; d record;
  v_day date := (now() at time zone 'Asia/Taipei')::date;
  v_list bigint; v_disc bigint := 0; v_line bigint; v_alloc jsonb; v_modules text[]; v_id uuid;
  v_sum bigint; v_acc bigint := 0; v_n int; v_i int := 0; v_part bigint; it record;
begin
  select * into q from public.quotes where id = p_quote;
  if q is null or not public.can_use_module(q.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if q.status not in ('draft','sent') then raise exception '報價已成交或已取消，不能再修改'; end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 999 then raise exception '數量不正確'; end if;

  select * into pl from public.price_plans where id = p_plan and tenant_id = q.tenant_id and status = 'active';
  if pl is null then raise exception '找不到價格方案'; end if;
  select * into pr from public.products where id = pl.product_id and tenant_id = q.tenant_id and status = 'active';
  if pr is null then raise exception '商品已封存'; end if;

  v_list := pl.amount * p_quantity;
  select * into d from public.best_discount(q.tenant_id, pr.id, pl.amount, v_day);
  if d.discount is not null and d.discount > 0 then v_disc := d.discount * p_quantity; end if;
  v_line := v_list - v_disc;

  -- 拆帳快照
  if pr.kind = 'bundle' then
    select coalesce(sum(allocated_amount), 0), count(*) into v_sum, v_n from public.bundle_items where bundle_id = pr.id and tenant_id = q.tenant_id;
    v_alloc := '[]'::jsonb;
    for it in select bi.product_id, p2.name, bi.allocated_amount from public.bundle_items bi join public.products p2 on p2.id = bi.product_id
              where bi.bundle_id = pr.id and bi.tenant_id = q.tenant_id order by bi.sort_order, bi.created_at loop
      v_i := v_i + 1;
      -- 依拆帳金額比例分配這一行的金額；最後一項補尾差，加總一定等於 v_line
      v_part := case when v_i = v_n then v_line - v_acc
                     when v_sum = 0 then 0
                     else round(v_line::numeric * it.allocated_amount / v_sum)::bigint end;
      v_acc := v_acc + v_part;
      v_alloc := v_alloc || jsonb_build_array(jsonb_build_object('product_id', it.product_id, 'name', it.name, 'amount', v_part, 'shares', public.share_snapshot(q.tenant_id, it.product_id, v_day)));
    end loop;
    select coalesce(array_agg(distinct pm.module_key), '{}') into v_modules from public.product_modules pm
      where pm.tenant_id = q.tenant_id and (pm.product_id = pr.id or pm.product_id in (select product_id from public.bundle_items where bundle_id = pr.id));
  else
    v_alloc := jsonb_build_array(jsonb_build_object('product_id', pr.id, 'name', pr.name, 'amount', v_line, 'shares', public.share_snapshot(q.tenant_id, pr.id, v_day)));
    select coalesce(array_agg(pm.module_key), '{}') into v_modules from public.product_modules pm where pm.tenant_id = q.tenant_id and pm.product_id = pr.id;
  end if;

  insert into public.quote_items (tenant_id, quote_id, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
                                  quantity, unit_amount, discount_amount, promotion_name, line_total, allocations, modules, sort_order)
  values (q.tenant_id, q.id, pr.id, pl.id, pr.name || case when pl.name <> '原價' then '（' || pl.name || '）' else '' end, pr.description, pr.kind,
          pl.billing, pl.service_months, pl.gift_days, pl.trial_days, p_quantity, pl.amount, v_disc, case when v_disc > 0 then d.promotion_name end, v_line,
          v_alloc, v_modules, (select coalesce(max(sort_order), 0) + 1 from public.quote_items where quote_id = q.id))
  returning id into v_id;
  perform public.recalc_quote(q.id);
  return v_id;
end $$;

create or replace function public.recalc_quote(p_quote uuid)
returns void language sql security definer set search_path = public as $$
  update public.quotes q set
    list_total = coalesce((select sum(unit_amount * quantity) from public.quote_items where quote_id = q.id), 0),
    discount_total = coalesce((select sum(discount_amount) from public.quote_items where quote_id = q.id), 0),
    total = coalesce((select sum(line_total) from public.quote_items where quote_id = q.id), 0)
  where q.id = p_quote
$$;
revoke execute on function public.recalc_quote(uuid) from anon, authenticated, public;

create or replace function public.remove_quote_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_quote uuid; v_tenant uuid; v_status text;
begin
  select qi.quote_id, q.tenant_id, q.status into v_quote, v_tenant, v_status from public.quote_items qi join public.quotes q on q.id = qi.quote_id where qi.id = p_item;
  if v_quote is null or not public.can_use_module(v_tenant, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if v_status not in ('draft','sent') then raise exception '報價已成交或已取消，不能再修改'; end if;
  delete from public.quote_items where id = p_item;
  perform public.recalc_quote(v_quote);
end $$;

-- 報價成交 → 建立訂單（整筆在同一個交易內完成；同一張報價只能轉一次）
create or replace function public.convert_quote_to_order(p_quote uuid, p_service_start date default null, p_due_on date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare q record; v_order uuid;
begin
  select * into q from public.quotes where id = p_quote for update;
  if q is null or not public.can_use_module(q.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if q.status not in ('draft','sent') then raise exception '這張報價已成交或已取消'; end if;
  if not exists (select 1 from public.quote_items where quote_id = q.id) then raise exception '報價沒有任何項目'; end if;

  insert into public.orders (tenant_id, customer_id, quote_id, source, created_by_type, currency, list_total, discount_total, total, service_start, due_on, note, created_by)
  values (q.tenant_id, q.customer_id, q.id, q.source, q.created_by_type, q.currency, q.list_total, q.discount_total, q.total,
          coalesce(p_service_start, (now() at time zone 'Asia/Taipei')::date), p_due_on, q.note, auth.uid())
  returning id into v_order;

  insert into public.order_items (tenant_id, order_id, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
                                  quantity, unit_amount, discount_amount, promotion_name, line_total, allocations, modules, sort_order)
  select tenant_id, v_order, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
         quantity, unit_amount, discount_amount, promotion_name, line_total, allocations, modules, sort_order
  from public.quote_items where quote_id = q.id;

  update public.quotes set status = 'accepted', order_id = v_order where id = q.id;
  return v_order;
end $$;

-- 收款確認後：重新計算已收金額與訂單狀態
create or replace function public.trg_payments_recalc()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_paid bigint; o record;
begin
  if tg_op = 'UPDATE' and new.status = 'confirmed' and old.status <> 'confirmed' then
    new.confirmed_by := auth.uid(); new.confirmed_at := now();
  end if;
  return new;
end $$;
create trigger payments_confirm_stamp before update of status on public.payments
  for each row execute function public.trg_payments_recalc();

create or replace function public.trg_payments_after()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_paid bigint; o record; v_status text;
begin
  select * into o from public.orders where id = new.order_id;
  select coalesce(sum(amount), 0) into v_paid from public.payments where order_id = new.order_id and status = 'confirmed';
  v_status := case when o.status = 'cancelled' then 'cancelled' when v_paid >= o.total and o.total > 0 then 'paid' when v_paid > 0 then 'partial' else 'pending' end;
  update public.orders set paid_total = v_paid, status = v_status,
         paid_at = case when v_status = 'paid' then coalesce(paid_at, now()) else null end
   where id = new.order_id;

  if tg_op = 'INSERT' then
    perform public.crm_log(o.tenant_id, o.customer_id, 'payment', '登記收款 NT$' || to_char(new.amount / 100, 'FM999,999,999') || '（' || o.code || '，待確認）', 'payment', new.id::text);
  elsif new.status <> old.status then
    perform public.crm_log(o.tenant_id, o.customer_id, 'payment',
      case new.status when 'confirmed' then '確認收款 NT$' when 'rejected' then '收款退回 NT$' else '收款改回待確認 NT$' end
      || to_char(new.amount / 100, 'FM999,999,999') || '（' || o.code || '）'
      || case when v_status = 'paid' and new.status = 'confirmed' then '，訂單已付清' else '' end, 'payment', new.id::text);
  end if;
  return new;
end $$;
create trigger payments_after after insert or update of status, amount on public.payments
  for each row execute function public.trg_payments_after();

-- 報價、訂單寫進客戶時間軸
create or replace function public.trg_quote_events()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.crm_log(new.tenant_id, new.customer_id, 'quote', '建立報價 ' || new.code || coalesce('「' || nullif(new.title, '') || '」', ''), 'quote', new.id::text);
  elsif new.status <> old.status then
    perform public.crm_log(new.tenant_id, new.customer_id, 'quote',
      case new.status when 'sent' then '報價已送出 ' when 'accepted' then '報價成交 ' when 'rejected' then '客人未接受報價 ' when 'cancelled' then '取消報價 ' else '報價改回草稿 ' end
      || new.code || '，金額 NT$' || to_char(new.total / 100, 'FM999,999,999'), 'quote', new.id::text);
  end if;
  return new;
end $$;
create trigger quotes_events after insert or update of status on public.quotes for each row execute function public.trg_quote_events();

create or replace function public.trg_order_events()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.crm_log(new.tenant_id, new.customer_id, 'order', '建立訂單 ' || new.code || '，金額 NT$' || to_char(new.total / 100, 'FM999,999,999'), 'order', new.id::text);
  elsif new.status = 'cancelled' and old.status <> 'cancelled' then
    perform public.crm_log(new.tenant_id, new.customer_id, 'order', '取消訂單 ' || new.code, 'order', new.id::text);
  end if;
  return new;
end $$;
create trigger orders_events after insert or update of status on public.orders for each row execute function public.trg_order_events();

-- =====================================================================
-- RLS：角色可用「報價與案件」且授權有效。訂單明細與報價明細只能經由上面的函式寫入（登入者沒有直接寫入權限）。
-- 確認收款需要「確認收款」權限。沒有任何刪除權限（報價明細只能經由函式在成交前移除）。
-- =====================================================================
alter table public.quotes      enable row level security;
alter table public.quote_items enable row level security;
alter table public.orders      enable row level security;
alter table public.order_items enable row level security;
alter table public.payments    enable row level security;

create policy quotes_read on public.quotes for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy quotes_insert on public.quotes for insert to authenticated
  with check (public.can_use_module(tenant_id, 'order') and created_by = auth.uid() and status = 'draft' and order_id is null and total = 0);
create policy quotes_update on public.quotes for update to authenticated
  using (public.can_use_module(tenant_id, 'order') and status in ('draft','sent'))
  with check (public.can_use_module(tenant_id, 'order') and status in ('draft','sent','rejected','cancelled'));

create policy quote_items_read on public.quote_items for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy orders_read on public.orders for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy orders_update on public.orders for update to authenticated
  using (public.can_use_module(tenant_id, 'order')) with check (public.can_use_module(tenant_id, 'order'));
create policy order_items_read on public.order_items for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());

create policy payments_read on public.payments for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy payments_insert on public.payments for insert to authenticated
  with check (public.can_use_module(tenant_id, 'order') and recorded_by = auth.uid() and status = 'pending');
-- 只有「確認收款」權限的人能改收款狀態
create policy payments_update on public.payments for update to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'payment.confirm'))
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'payment.confirm'));

-- 先收回 Supabase 預設給的權限（本機與部分專案會自動開放新表），再只開放需要的
revoke all on public.quotes, public.quote_items, public.orders, public.order_items, public.payments from anon, authenticated;
grant all on public.quotes, public.quote_items, public.orders, public.order_items, public.payments to service_role;
grant select on public.quotes, public.quote_items, public.orders, public.order_items, public.payments to authenticated;
grant insert (tenant_id, customer_id, title, valid_until, source, note, created_by) on public.quotes to authenticated;
grant update (title, status, valid_until, source, note) on public.quotes to authenticated;
-- 訂單：只能改期限、服務開始日、備註、取消；金額與狀態由資料庫計算
grant update (service_start, due_on, note) on public.orders to authenticated;
grant insert (tenant_id, order_id, kind, method, amount, account_last5, paid_on, note, recorded_by) on public.payments to authenticated;
grant update (status) on public.payments to authenticated;

revoke execute on function public.add_quote_item(uuid, uuid, int), public.remove_quote_item(uuid), public.convert_quote_to_order(uuid, date, date) from anon, public;
grant execute on function public.add_quote_item(uuid, uuid, int), public.remove_quote_item(uuid), public.convert_quote_to_order(uuid, date, date) to authenticated, service_role;
grant execute on function public.best_discount(uuid, uuid, bigint, date), public.public_code(text) to authenticated, service_role;

-- 取消訂單：只能取消還沒收到任何確認款項的訂單
create or replace function public.cancel_order(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  select * into o from public.orders where id = p_order for update;
  if o is null or not public.can_use_module(o.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if o.paid_total > 0 then raise exception '已有確認收款的訂單不能取消，請先處理退款'; end if;
  update public.orders set status = 'cancelled' where id = p_order;
end $$;
revoke execute on function public.cancel_order(uuid) from anon, public;
grant execute on function public.cancel_order(uuid) to authenticated, service_role;

-- =====================================================================
-- 案件追蹤（業主 12/12 要求）：每張訂單就是一個案件
--   * 簽約日＋工作天數 → 交付期限（從簽約隔天開始算，只跳過六日）
--   * 交付進度：例如短影音 30 支，已排程幾支、已發布幾支
--   * 成本：外包、拍攝、廣告費…一筆一筆記；每月報表＝當月確認收款 − 當月成本
-- =====================================================================
alter table public.orders add column title text not null default '' check (char_length(title) <= 80);
alter table public.orders add column signed_on date;
alter table public.orders add column work_days int check (work_days is null or work_days between 1 and 365);
alter table public.orders add column delivered_at timestamptz;   -- 標記結案

-- 商品的交付內容範本（例：[{"label":"短影音","qty":30},{"label":"圖文","qty":30}]），成交時複製到案件
alter table public.products add column deliverables jsonb not null default '[]'::jsonb
  check (jsonb_typeof(deliverables) = 'array' and jsonb_array_length(deliverables) <= 20);
grant update (deliverables) on public.products to authenticated;
alter table public.quote_items add column deliverables jsonb not null default '[]'::jsonb;
alter table public.order_items add column deliverables jsonb not null default '[]'::jsonb;

-- 從 p_start 隔天開始算第 p_days 個工作天
create or replace function public.add_work_days(p_tenant uuid, p_start date, p_days int)
returns date language plpgsql stable security definer set search_path = public as $$
declare d date := p_start; n int := 0;
begin
  if p_start is null or p_days is null or p_days < 1 then return null; end if;
  while n < p_days loop
    d := d + 1;
    if extract(isodow from d) < 6 then n := n + 1; end if;   -- 只跳過六日（業主 12/12 決定）
    if d > p_start + 3650 then return null; end if;
  end loop;
  return d;
end $$;

-- 剩幾個工作天（今天到期限；今天不算；已逾期回傳負數的日曆天）
create or replace function public.work_days_left(p_tenant uuid, p_due date)
returns int language plpgsql stable security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Taipei')::date; n int := 0;
begin
  if p_due is null then return null; end if;
  if p_due < d then return p_due - d; end if;
  while d < p_due loop
    d := d + 1;
    if extract(isodow from d) < 6 then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- 簽約日或工作天數變動 → 自動算交付期限（也可以手動覆寫 due_on）
create or replace function public.trg_orders_due()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.signed_on is not null and new.work_days is not null
     and (tg_op = 'INSERT' or new.signed_on is distinct from old.signed_on or new.work_days is distinct from old.work_days) then
    new.due_on := public.add_work_days(new.tenant_id, new.signed_on, new.work_days);
  end if;
  return new;
end $$;
create trigger orders_due before insert or update of signed_on, work_days on public.orders
  for each row execute function public.trg_orders_due();

create table public.order_deliverables (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  order_id    uuid not null,
  label       text not null check (char_length(trim(label)) between 1 and 30),
  target_qty  int not null default 0 check (target_qty between 0 and 9999),
  scheduled_qty int not null default 0 check (scheduled_qty between 0 and 9999),   -- 已排程
  done_qty    int not null default 0 check (done_qty between 0 and 9999),          -- 已發布／已交付
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index order_deliverables_order on public.order_deliverables(tenant_id, order_id);
create trigger order_deliverables_touch before update on public.order_deliverables for each row execute function public.touch_updated_at();

create table public.order_costs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  order_id    uuid not null,
  spent_on    date not null default ((now() at time zone 'Asia/Taipei')::date),
  category    text not null default '其他' check (char_length(trim(category)) between 1 and 20),   -- 外包、拍攝、廣告費…
  amount      bigint not null check (amount > 0),
  note        text not null default '' check (char_length(note) <= 200),
  status      text not null default 'active' check (status in ('active','void')),             -- 記錯了用「作廢」，不刪除
  recorded_by uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id)
);
create index order_costs_order on public.order_costs(tenant_id, order_id);
create index order_costs_month on public.order_costs(tenant_id, spent_on);

-- 手動新增案件（沒有報價也能直接建）：一個自訂項目
create or replace function public.create_manual_order(p_customer uuid, p_title text, p_amount bigint, p_signed_on date, p_work_days int, p_deliverables jsonb default '[]'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare c record; v_order uuid; v_item jsonb; v_i int := 0;
begin
  select * into c from public.customers where id = p_customer;
  if c is null or not public.can_use_module(c.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if p_amount is null or p_amount < 0 or p_amount > 100000000000 then raise exception '金額不正確'; end if;
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 80 then raise exception '請輸入案件名稱'; end if;
  insert into public.orders (tenant_id, customer_id, title, list_total, total, signed_on, work_days, service_start, created_by)
  values (c.tenant_id, c.id, trim(p_title), p_amount, p_amount, p_signed_on, p_work_days, coalesce(p_signed_on, (now() at time zone 'Asia/Taipei')::date), auth.uid())
  returning id into v_order;
  insert into public.order_items (tenant_id, order_id, name, billing, unit_amount, line_total, allocations, deliverables)
  values (c.tenant_id, v_order, trim(p_title), 'one_time', p_amount, p_amount, '[]'::jsonb, coalesce(p_deliverables, '[]'::jsonb));
  for v_item in select * from jsonb_array_elements(coalesce(p_deliverables, '[]'::jsonb)) loop
    v_i := v_i + 1;
    insert into public.order_deliverables (tenant_id, order_id, label, target_qty, sort_order)
    values (c.tenant_id, v_order, left(trim(v_item ->> 'label'), 30), greatest(0, least(9999, coalesce((v_item ->> 'qty')::int, 0))), v_i);
  end loop;
  return v_order;
end $$;

-- 報價轉訂單時：把商品的交付內容（× 數量）建成案件的交付進度
create or replace function public.trg_order_items_deliverables()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_item jsonb;
begin
  if tg_op = 'INSERT' and new.price_plan_id is not null then
    for v_item in select * from jsonb_array_elements(new.deliverables) loop
      insert into public.order_deliverables (tenant_id, order_id, label, target_qty, sort_order)
      values (new.tenant_id, new.order_id, left(trim(v_item ->> 'label'), 30), greatest(0, least(9999, coalesce((v_item ->> 'qty')::int, 0) * new.quantity)), new.sort_order);
    end loop;
  end if;
  return new;
end $$;
create trigger order_items_deliverables after insert on public.order_items for each row execute function public.trg_order_items_deliverables();

-- 報價明細也記下交付內容快照
create or replace function public.trg_quote_items_deliverables()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.product_id is not null then
    select coalesce(deliverables, '[]'::jsonb) into new.deliverables from public.products where id = new.product_id;
  end if;
  return new;
end $$;
create trigger quote_items_deliverables before insert on public.quote_items for each row execute function public.trg_quote_items_deliverables();

-- convert_quote_to_order 要把 deliverables 欄位一起複製，並帶入簽約日與工作天數
create or replace function public.convert_quote_to_order(p_quote uuid, p_service_start date default null, p_due_on date default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare q record; v_order uuid; v_signed date := coalesce(p_service_start, (now() at time zone 'Asia/Taipei')::date);
begin
  select * into q from public.quotes where id = p_quote for update;
  if q is null or not public.can_use_module(q.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if q.status not in ('draft','sent') then raise exception '這張報價已成交或已取消'; end if;
  if not exists (select 1 from public.quote_items where quote_id = q.id) then raise exception '報價沒有任何項目'; end if;

  insert into public.orders (tenant_id, customer_id, quote_id, title, source, created_by_type, currency, list_total, discount_total, total, signed_on, work_days, service_start, note, created_by)
  values (q.tenant_id, q.customer_id, q.id, q.title, q.source, q.created_by_type, q.currency, q.list_total, q.discount_total, q.total,
          v_signed, case when p_due_on is null then 25 end, v_signed, q.note, auth.uid())
  returning id into v_order;
  if p_due_on is not null then update public.orders set due_on = p_due_on where id = v_order; end if;

  insert into public.order_items (tenant_id, order_id, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
                                  quantity, unit_amount, discount_amount, promotion_name, line_total, allocations, modules, deliverables, sort_order)
  select tenant_id, v_order, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
         quantity, unit_amount, discount_amount, promotion_name, line_total, allocations, modules, deliverables, sort_order
  from public.quote_items where quote_id = q.id;

  update public.quotes set status = 'accepted', order_id = v_order where id = q.id;
  return v_order;
end $$;

-- 成本寫進客戶時間軸
create or replace function public.trg_cost_events()
returns trigger language plpgsql security definer set search_path = public as $$
declare o record;
begin
  select tenant_id, customer_id, code into o from public.orders where id = new.order_id;
  if tg_op = 'INSERT' then
    perform public.crm_log(o.tenant_id, o.customer_id, 'order', '記錄成本 ' || new.category || ' NT$' || to_char(new.amount / 100, 'FM999,999,999') || '（' || o.code || '）', 'order_cost', new.id::text);
  elsif new.status = 'void' and old.status <> 'void' then
    perform public.crm_log(o.tenant_id, o.customer_id, 'order', '作廢成本 ' || new.category || ' NT$' || to_char(new.amount / 100, 'FM999,999,999') || '（' || o.code || '）', 'order_cost', new.id::text);
  end if;
  return new;
end $$;
create trigger order_costs_events after insert or update of status on public.order_costs for each row execute function public.trg_cost_events();

-- 每月損益（收入＝當月確認入帳；成本＝當月有效成本）
create or replace function public.monthly_pnl(p_tenant uuid, p_month date)
returns table (income bigint, cost bigint, profit bigint, paid_orders int, new_orders int)
language sql stable security definer set search_path = public as $$
  with m as (select date_trunc('month', p_month)::date as s, (date_trunc('month', p_month) + interval '1 month')::date as e),
  inc as (select coalesce(sum(p.amount), 0)::bigint v from public.payments p, m
          where p.tenant_id = p_tenant and p.status = 'confirmed' and (p.confirmed_at at time zone 'Asia/Taipei')::date >= m.s and (p.confirmed_at at time zone 'Asia/Taipei')::date < m.e),
  cst as (select coalesce(sum(c.amount), 0)::bigint v from public.order_costs c, m
          where c.tenant_id = p_tenant and c.status = 'active' and c.spent_on >= m.s and c.spent_on < m.e)
  select inc.v, cst.v, inc.v - cst.v,
    (select count(*)::int from public.orders o, m where o.tenant_id = p_tenant and (o.paid_at at time zone 'Asia/Taipei')::date >= m.s and (o.paid_at at time zone 'Asia/Taipei')::date < m.e),
    (select count(*)::int from public.orders o, m where o.tenant_id = p_tenant and o.status <> 'cancelled' and coalesce(o.signed_on, (o.created_at at time zone 'Asia/Taipei')::date) >= m.s and coalesce(o.signed_on, (o.created_at at time zone 'Asia/Taipei')::date) < m.e)
  from inc, cst
  where public.can_use_module(p_tenant, 'order') and public.has_permission(p_tenant, 'revenue.manage')
$$;

alter table public.order_deliverables enable row level security;
alter table public.order_costs        enable row level security;


create policy deliverables_read on public.order_deliverables for select to authenticated using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy deliverables_insert on public.order_deliverables for insert to authenticated with check (public.can_use_module(tenant_id, 'order'));
create policy deliverables_update on public.order_deliverables for update to authenticated
  using (public.can_use_module(tenant_id, 'order')) with check (public.can_use_module(tenant_id, 'order'));

-- 成本屬於經營數字：需要「合作夥伴與分潤設定」權限（預設只有老闆）
create policy costs_read on public.order_costs for select to authenticated
  using ((public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage')) or public.is_platform_admin());
create policy costs_insert on public.order_costs for insert to authenticated
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage') and recorded_by = auth.uid());
create policy costs_update on public.order_costs for update to authenticated
  using (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'))
  with check (public.can_use_module(tenant_id, 'order') and public.has_permission(tenant_id, 'revenue.manage'));

revoke all on public.order_deliverables, public.order_costs from anon, authenticated;
grant all on public.order_deliverables, public.order_costs to service_role;
grant select, insert on public.order_deliverables, public.order_costs to authenticated;
grant update (label, target_qty, scheduled_qty, done_qty, sort_order) on public.order_deliverables to authenticated;
grant update (status) on public.order_costs to authenticated;
grant update (title, signed_on, work_days, delivered_at) on public.orders to authenticated;

revoke execute on function public.create_manual_order(uuid, text, bigint, date, int, jsonb), public.monthly_pnl(uuid, date) from anon, public;
grant execute on function public.create_manual_order(uuid, text, bigint, date, int, jsonb), public.monthly_pnl(uuid, date),
  public.add_work_days(uuid, date, int), public.work_days_left(uuid, date) to authenticated, service_role;
revoke execute on function public.add_work_days(uuid, date, int), public.work_days_left(uuid, date) from anon;
