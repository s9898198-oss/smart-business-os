-- =====================================================================
-- 社群篇數統計：平台上找不到的貼文怎麼算（業主 2026-12-30）
--
--   * 平台確認過發布成功的貼文，之後在平台上找不到（例：客人自己刪文）→ 仍算已排、已完成
--   * 還沒發布就在平台上找不到的 → 不算（畫面列為待核對），重新出現後自動算回來
--   * 跟畫面的 src/lib/social/alerts.ts 是同一套算法，兩邊要一起改
--   * 只換這一個計算函式，沒有新增或刪除欄位；自動開始營運日的規則不變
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
      select count(distinct p.id) filter (where t.result = 'success' or (t.result in ('pending','unknown') and p.status not in ('draft','failed') and p.missing_since is null)),
             count(distinct p.id) filter (where t.result = 'success')
        into s_sched, s_done
        from public.social_posts p
        join public.social_post_targets t on t.post_id = p.id
        join public.social_accounts a on a.id = t.account_id
       where a.tenant_id = o.tenant_id and a.order_id = o.id and p.scheduled_at is not null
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
