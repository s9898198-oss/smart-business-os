-- =====================================================================
-- 準備期：跟均祐企業（社群圖文工作室 deadlines.py）同一套算法
-- 業主 2026-12-12：「就像均祐企業一樣會有到期日提醒」
--
--   * 每個案件自己選「日曆天」或「工作天」；工作天只算週一到週五，再扣掉手動填的休假日
--   * 簽約隔天算第 1 天，數到第 work_days 天（預設 25）＝準備到期日
--   * 提醒三次：剩 7 天、剩 3 天、到期當天（以「計算日」為單位，跟原系統一樣）
--   * 服務期從準備到期日開始算 service_months 個月（方案三 3 個月、方案一二 2 個月）
--   * 已經開始營運（started_on 有值）就不再報「準備期逾期」
-- 全部用一般程式計算，不經過 AI。
-- =====================================================================

alter table public.orders add column day_mode text not null default 'business' check (day_mode in ('business','calendar'));
alter table public.orders add column holidays date[] not null default '{}' check (coalesce(array_length(holidays, 1), 0) <= 120);
alter table public.orders add column prep_r7_on date;          -- 剩 7 天提醒日
alter table public.orders add column prep_r3_on date;          -- 剩 3 天提醒日
alter table public.orders add column service_months int check (service_months is null or service_months between 1 and 120);
alter table public.orders add column service_end_on date;      -- 服務期結束日＝準備到期日＋服務月數
alter table public.orders add column started_on date;          -- 實際開始營運日（有就不再報準備期逾期）
alter table public.orders add column started_note text not null default '' check (char_length(started_note) <= 200);

-- 準備期的每一個「計算日」（簽約隔天起），回傳陣列；最後一天就是到期日
create or replace function public.prep_days(p_start date, p_days int, p_mode text, p_holidays date[])
returns date[] language plpgsql immutable set search_path = public as $$
declare d date := p_start; out date[] := '{}';
begin
  if p_start is null or p_days is null or p_days < 1 then return null; end if;
  while coalesce(array_length(out, 1), 0) < p_days loop
    d := d + 1;
    if p_mode = 'calendar' or (extract(isodow from d) < 6 and not (d = any (coalesce(p_holidays, '{}')))) then
      out := out || d;
    end if;
    if d > p_start + 3650 then return null; end if;
  end loop;
  return out;
end $$;

-- 剩幾個計算日（今天不算；今天到期＝0；已逾期回傳負數的日曆天）
create or replace function public.prep_days_left(p_due date, p_mode text, p_holidays date[])
returns int language plpgsql stable set search_path = public as $$
declare t date := (now() at time zone 'Asia/Taipei')::date; d date; n int := 0;
begin
  if p_due is null then return null; end if;
  if p_due < t then return p_due - t; end if;
  d := t;
  while d < p_due loop
    d := d + 1;
    if p_mode = 'calendar' or (extract(isodow from d) < 6 and not (d = any (coalesce(p_holidays, '{}')))) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- 簽約日、天數、算法或休假日變動 → 重算到期日與兩個提醒日；到期日或服務月數變動 → 重算服務期結束日
-- （到期日仍可以手動覆寫：只改 due_on、不改簽約日與天數時不會被蓋掉）
create or replace function public.trg_orders_due()
returns trigger language plpgsql security definer set search_path = public as $$
declare v date[]; n int;
begin
  if new.signed_on is not null and new.work_days is not null
     and (tg_op = 'INSERT' or new.signed_on is distinct from old.signed_on or new.work_days is distinct from old.work_days
          or new.day_mode is distinct from old.day_mode or new.holidays is distinct from old.holidays) then
    v := public.prep_days(new.signed_on, new.work_days, new.day_mode, new.holidays);
    n := coalesce(array_length(v, 1), 0);
    new.due_on := case when n > 0 then v[n] end;
    new.prep_r7_on := case when n >= 8 then v[n - 7] end;
    new.prep_r3_on := case when n >= 4 then v[n - 3] end;
  elsif tg_op = 'UPDATE' and new.due_on is distinct from old.due_on and new.signed_on is not distinct from old.signed_on then
    -- 手動改到期日：提醒日跟著用同一算法往回推
    new.prep_r7_on := null; new.prep_r3_on := null;
  end if;
  new.service_end_on := case when new.due_on is not null and new.service_months is not null
                             then (new.due_on + make_interval(months => new.service_months))::date end;
  return new;
end $$;
drop trigger if exists orders_due on public.orders;
create trigger orders_due before insert or update of signed_on, work_days, day_mode, holidays, due_on, service_months on public.orders
  for each row execute function public.trg_orders_due();

-- 報價成交時，案件的服務月數取明細裡最長的那一項（方案三 3 個月）
create or replace function public.trg_order_items_service_months()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.service_months is not null then
    update public.orders set service_months = greatest(coalesce(service_months, 0), new.service_months)
    where id = new.order_id and (service_months is null or service_months < new.service_months);
  end if;
  return new;
end $$;
create trigger order_items_service_months after insert on public.order_items
  for each row execute function public.trg_order_items_service_months();

-- 手動新增案件：多了算法、休假日、服務月數（舊的呼叫方式照樣能用）
drop function if exists public.create_manual_order(uuid, text, bigint, date, int, jsonb);
create or replace function public.create_manual_order(p_customer uuid, p_title text, p_amount bigint, p_signed_on date, p_work_days int,
  p_deliverables jsonb default '[]'::jsonb, p_day_mode text default 'business', p_holidays date[] default '{}', p_service_months int default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c record; v_order uuid; v_item jsonb; v_i int := 0;
begin
  select * into c from public.customers where id = p_customer;
  if c is null or not public.can_use_module(c.tenant_id, 'order') then raise exception '沒有權限' using errcode = '42501'; end if;
  if p_amount is null or p_amount < 0 or p_amount > 100000000000 then raise exception '金額不正確'; end if;
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 80 then raise exception '請輸入案件名稱'; end if;
  if coalesce(p_day_mode, 'business') not in ('business','calendar') then raise exception '請選擇工作天或日曆天'; end if;
  insert into public.orders (tenant_id, customer_id, title, list_total, total, signed_on, work_days, day_mode, holidays, service_months, service_start, created_by)
  values (c.tenant_id, c.id, trim(p_title), p_amount, p_amount, p_signed_on, p_work_days, coalesce(p_day_mode, 'business'),
          case when coalesce(p_day_mode, 'business') = 'business' then coalesce(p_holidays, '{}') else '{}' end, p_service_months,
          coalesce(p_signed_on, (now() at time zone 'Asia/Taipei')::date), auth.uid())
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

-- 既有案件：重算提醒日與服務期（原本都是工作天，到期日不變）
update public.orders o set service_months = s.m
from (select order_id, max(service_months) m from public.order_items where service_months is not null group by order_id) s
where s.order_id = o.id and o.service_months is null;
update public.orders o set
  prep_r7_on = case when array_length(v.d, 1) >= 8 then v.d[array_length(v.d, 1) - 7] end,
  prep_r3_on = case when array_length(v.d, 1) >= 4 then v.d[array_length(v.d, 1) - 3] end
from (select id, public.prep_days(signed_on, work_days, day_mode, holidays) d from public.orders where signed_on is not null and work_days is not null) v
where v.id = o.id and o.due_on = v.d[array_length(v.d, 1)];

grant update (day_mode, holidays, service_months, started_on, started_note) on public.orders to authenticated;
revoke execute on function public.create_manual_order(uuid, text, bigint, date, int, jsonb, text, date[], int) from anon, public;
grant execute on function public.create_manual_order(uuid, text, bigint, date, int, jsonb, text, date[], int) to authenticated, service_role;
revoke execute on function public.prep_days(date, int, text, date[]), public.prep_days_left(date, text, date[]) from anon, public;
grant execute on function public.prep_days(date, int, text, date[]), public.prep_days_left(date, text, date[]) to authenticated, service_role;
