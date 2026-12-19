-- =====================================================================
-- 案件與社群發布同步補強（業主 2026-12-19：「水晶案件已發布、排程了，都沒有更新」）
--
--   * 案件綁了社群帳號、平台回報第一篇發布成功 → 自動填「實際開始營運日」，
--     案件從「未進行」移到「進行中」，不再報準備期到期（以前要手動填）
--   * 用其他方式交付（逐件紀錄）第一件已交 → 同樣自動開始營運
--   * 已經手動填過開始營運日的不動；已結案、已取消的不動
--   * 部署後立刻替所有綁了帳號的案件重算一次
-- =====================================================================

create or replace function public.refresh_order_delivery(p_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record; d record; k text; linked boolean; s_sched int; s_done int; i_sched int; i_done int; has_items boolean;
  first_post date; first_item date; first_day date;
  today date := (now() at time zone 'Asia/Taipei')::date;
begin
  select id, tenant_id, service_end_on, started_on, status, delivered_at into o from public.orders where id = p_order;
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

  -- 第一篇發布成功／第一件交付 → 自動開始營運（沒填過、還在進行的案件才填）
  if o.started_on is null and o.status <> 'cancelled' and o.delivered_at is null then
    if linked then
      select min((p.scheduled_at at time zone 'Asia/Taipei')::date) into first_post
        from public.social_posts p
        join public.social_post_targets t on t.post_id = p.id
        join public.social_accounts a on a.id = t.account_id
       where a.tenant_id = o.tenant_id and a.order_id = o.id and t.result = 'success' and p.missing_since is null and p.scheduled_at is not null;
    end if;
    select min(delivered_on) into first_item from public.delivery_items where order_id = o.id and delivered_on is not null and delivered_on <= today;
    first_day := least(first_post, first_item);   -- least 會略過 null
    if first_day is not null then
      update public.orders set started_on = least(first_day, today),
             started_note = case when first_post is not null and (first_item is null or first_post <= first_item)
                                 then '第一篇已發布（系統自動）' else '第一件已交付（系統自動）' end
       where id = o.id and started_on is null;
    end if;
  end if;
end $$;

revoke execute on function public.refresh_order_delivery(uuid) from anon, public, authenticated;
grant execute on function public.refresh_order_delivery(uuid) to service_role;

-- 部署後立刻重算：所有綁了社群帳號、或有逐件紀錄的案件
do $$
declare r record;
begin
  for r in select distinct order_id from public.social_accounts where order_id is not null
           union select distinct order_id from public.delivery_items loop
    perform public.refresh_order_delivery(r.order_id);
  end loop;
end $$;
