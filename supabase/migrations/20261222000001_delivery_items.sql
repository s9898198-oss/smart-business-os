-- =====================================================================
-- 交付逐件紀錄＋案件搬遷：跟均祐企業「交付進度」同一套算法
-- 搬遷均祐企業 2026-12-12
--
--   * 合約：服務期內沒交齊約定的影音／貼文數要全額退款 → 交付數量要逐件看得到
--   * 圖文：社群排程裡綁到這個案件的帳號，一篇貼文算一件（投多個帳號也只算一件）
--       已排程＝排在服務期內、平台還沒回報失敗；已完成＝平台回報這個帳號發布成功
--   * 其他方式交付（例：用 LINE 傳短影音給客戶）：逐件登記，同一案件同一類同一標題只算一件
--   * 有自動來源的交付項目，數字由系統算，不用手填
--   * 服務期：服務開始日（空白＝準備到期日）＋服務月數；均祐企業手動改過服務期的案件照搬
--   * 案件可以記住均祐企業原本的編號（legacy_ref），重複匯入不會多出案件
-- =====================================================================

alter table public.orders add column legacy_ref text not null default '' check (char_length(legacy_ref) <= 100);
create unique index orders_legacy_ref on public.orders(tenant_id, legacy_ref) where legacy_ref <> '';
alter table public.orders add column service_start_on date;   -- 服務開始日（空白＝準備到期日）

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
    new.prep_r7_on := null; new.prep_r3_on := null;
  end if;
  new.service_end_on := case when coalesce(new.service_start_on, new.due_on) is not null and new.service_months is not null
                             then (coalesce(new.service_start_on, new.due_on) + make_interval(months => new.service_months))::date end;
  return new;
end $$;
drop trigger if exists orders_due on public.orders;
create trigger orders_due before insert or update of signed_on, work_days, day_mode, holidays, due_on, service_months, service_start_on on public.orders
  for each row execute function public.trg_orders_due();
grant update (service_start_on) on public.orders to authenticated;

-- 交付項目：數字是不是系統自動算的（social＝社群排程＋逐件紀錄；items＝只有逐件紀錄）
alter table public.order_deliverables add column auto_source text not null default '' check (auto_source in ('','social','items'));

create table public.delivery_items (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  order_id     uuid not null,
  kind         text not null check (kind in ('post','video','other')),        -- 圖文／短影音／其他
  title        text not null check (char_length(trim(title)) between 1 and 200),
  made_on      date,                                                         -- 做好的日期
  delivered_on date,                                                         -- 交給客戶的日期（空白＝還沒交）
  how          text not null default '' check (how in ('','other','platform')),   -- other＝用其他方式交付（例：LINE）
  note         text not null default '' check (char_length(note) <= 500),
  legacy_ref   text not null default '' check (char_length(legacy_ref) <= 100),
  created_by   uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
-- 同一案件、同一類、同一標題只算一件（重做或改版不會變成兩件）
create unique index delivery_items_one on public.delivery_items(tenant_id, order_id, kind, lower(trim(title)));
create index delivery_items_order on public.delivery_items(tenant_id, order_id);
create trigger delivery_items_touch before update on public.delivery_items for each row execute function public.touch_updated_at();

-- 交付項目對應哪一類：名稱有「影音／影片」→ 短影音；有「圖文／貼文」→ 圖文
create or replace function public.deliverable_kind(p_label text)
returns text language sql immutable as $$
  select case when p_label ~* '影音|影片|video|reel' then 'video' when p_label ~* '圖文|貼文|post' then 'post' end
$$;

-- 重算一個案件的交付數字
create or replace function public.refresh_order_delivery(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record; d record; k text; linked boolean; s_sched int; s_done int; i_sched int; i_done int; has_items boolean;
  today date := (now() at time zone 'Asia/Taipei')::date;
begin
  select id, tenant_id, service_end_on into o from public.orders where id = p_order;
  if o.id is null then return; end if;
  select exists (select 1 from public.social_accounts a where a.tenant_id = o.tenant_id and a.order_id = o.id) into linked;
  for d in select id, label, auto_source from public.order_deliverables where order_id = o.id loop
    k := public.deliverable_kind(d.label);
    if k is null then continue; end if;
    s_sched := 0; s_done := 0;
    if k = 'post' and linked then
      select count(distinct p.id) filter (where t.result in ('pending','success','unknown') and p.status not in ('draft','failed')),
             count(distinct p.id) filter (where t.result = 'success')
        into s_sched, s_done
        from public.social_posts p
        join public.social_post_targets t on t.post_id = p.id
        join public.social_accounts a on a.id = t.account_id
       where a.tenant_id = o.tenant_id and a.order_id = o.id and p.missing_since is null and p.scheduled_at is not null
         and (o.service_end_on is null or ((p.scheduled_at at time zone 'Asia/Taipei')::date) <= o.service_end_on);
    end if;
    select count(*) filter (where delivered_on is not null and (o.service_end_on is null or delivered_on <= o.service_end_on)),
           count(*) filter (where delivered_on is not null and delivered_on <= today and (o.service_end_on is null or delivered_on <= o.service_end_on)),
           count(*) > 0
      into i_sched, i_done, has_items
      from public.delivery_items where order_id = o.id and kind = k;
    if (k = 'post' and linked) or has_items then
      update public.order_deliverables set scheduled_qty = least(9999, s_sched + i_sched), done_qty = least(9999, s_done + i_done),
             auto_source = case when k = 'post' and linked then 'social' else 'items' end
       where id = d.id and (scheduled_qty, done_qty, auto_source) is distinct from (least(9999, s_sched + i_sched), least(9999, s_done + i_done), case when k = 'post' and linked then 'social' else 'items' end);
    elsif d.auto_source <> '' then
      update public.order_deliverables set auto_source = '' where id = d.id;   -- 自動來源都拿掉了：數字留著，改回手填
    end if;
  end loop;
end $$;

-- 一家商家所有綁了社群帳號的案件（社群同步完呼叫）
create or replace function public.refresh_tenant_delivery(p_tenant uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select distinct order_id from public.social_accounts where tenant_id = p_tenant and order_id is not null loop
    perform public.refresh_order_delivery(r.order_id);
  end loop;
end $$;

-- 觸發重算：逐件紀錄變動、帳號換綁案件、服務期變動、新增交付項目
create or replace function public.trg_delivery_items_refresh()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.order_id <> new.order_id) then perform public.refresh_order_delivery(old.order_id); end if;
  if tg_op in ('INSERT','UPDATE') then perform public.refresh_order_delivery(new.order_id); end if;
  return null;
end $$;
create trigger delivery_items_refresh after insert or update or delete on public.delivery_items
  for each row execute function public.trg_delivery_items_refresh();

create or replace function public.trg_social_accounts_refresh()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.order_id is not null then perform public.refresh_order_delivery(old.order_id); end if;
  if new.order_id is not null and new.order_id is distinct from old.order_id then perform public.refresh_order_delivery(new.order_id); end if;
  return null;
end $$;
create trigger social_accounts_refresh_delivery after update of order_id on public.social_accounts
  for each row when (old.order_id is distinct from new.order_id) execute function public.trg_social_accounts_refresh();

create or replace function public.trg_orders_refresh_delivery()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.refresh_order_delivery(new.id);
  return null;
end $$;
create trigger orders_refresh_delivery after update of service_end_on on public.orders
  for each row when (old.service_end_on is distinct from new.service_end_on) execute function public.trg_orders_refresh_delivery();

create or replace function public.trg_deliverables_refresh()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.refresh_order_delivery(new.order_id);
  return null;
end $$;
create trigger order_deliverables_refresh after insert or update of label on public.order_deliverables
  for each row execute function public.trg_deliverables_refresh();

alter table public.delivery_items enable row level security;
create policy delivery_items_read on public.delivery_items for select to authenticated
  using (public.can_use_module(tenant_id, 'order') or public.is_platform_admin());
create policy delivery_items_insert on public.delivery_items for insert to authenticated
  with check (public.can_use_module(tenant_id, 'order') and created_by = auth.uid());
create policy delivery_items_update on public.delivery_items for update to authenticated
  using (public.can_use_module(tenant_id, 'order')) with check (public.can_use_module(tenant_id, 'order'));
create policy delivery_items_delete on public.delivery_items for delete to authenticated
  using (public.can_use_module(tenant_id, 'order'));

revoke all on public.delivery_items from anon, authenticated;
grant all on public.delivery_items to service_role;
grant select, delete on public.delivery_items to authenticated;
grant insert (tenant_id, order_id, kind, title, made_on, delivered_on, how, note, created_by) on public.delivery_items to authenticated;
grant update (title, made_on, delivered_on, how, note) on public.delivery_items to authenticated;

revoke execute on function public.refresh_order_delivery(uuid), public.refresh_tenant_delivery(uuid),
  public.trg_delivery_items_refresh(), public.trg_social_accounts_refresh(), public.trg_orders_refresh_delivery(), public.trg_deliverables_refresh()
  from anon, public, authenticated;
grant execute on function public.refresh_order_delivery(uuid), public.refresh_tenant_delivery(uuid) to service_role;
grant execute on function public.deliverable_kind(text) to authenticated, service_role;
