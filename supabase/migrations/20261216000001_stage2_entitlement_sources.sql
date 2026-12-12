-- =====================================================================
-- 第二階段 2-4：多來源功能授權（D-035）＋收款確認後自動開通
--
-- 同一家商家的同一個功能，可以同時有多筆「授權來源」：買斷、贈送、試用、月費／年費訂閱、組合方案、平台手動開通。
-- 只要還有任何一筆有效、而且依賴的功能也有效，功能就繼續可用；不會因為其中一筆到期或取消而連帶停用。
-- 第一階段的 tenant_entitlements 保留不動，改由 recompute_tenant_entitlements() 依來源自動計算後寫回，
-- 所以 module_active()、選單、RLS 與第一階段驗收都不用改。
-- 停用功能不刪除任何資料（只是看不到、不能寫，續約後原樣恢復）。
-- =====================================================================

create table public.entitlement_sources (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,      -- 拿到功能的商家
  module_key     text not null references public.modules(key),
  source_type    text not null check (source_type in ('purchase','gift','trial','subscription','bundle','manual')),
  starts_on      date not null default ((now() at time zone 'Asia/Taipei')::date),
  expires_on     date,                                                               -- null＝不到期（例：買斷）；到期日當天仍可使用
  status         text not null default 'active' check (status in ('active','cancelled')),
  order_id       uuid references public.orders(id),                                  -- 來自哪一筆訂單（我們公司賣出的）
  order_item_id  uuid references public.order_items(id),
  quota          jsonb not null default '{}'::jsonb,                                 -- 這個來源附帶的額度（階段 7、8 使用）
  note           text not null default '' check (char_length(note) <= 200),
  cancel_reason  text check (cancel_reason is null or char_length(cancel_reason) <= 200),
  created_by     uuid references auth.users(id),
  cancelled_by   uuid references auth.users(id),
  cancelled_at   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (expires_on is null or starts_on <= expires_on)
);
create index entitlement_sources_tenant on public.entitlement_sources(tenant_id, module_key, status);
-- 同一筆訂單明細、同一功能、同一種來源只會建立一次（收款確認重送也不會重複開通）
create unique index entitlement_sources_once on public.entitlement_sources(order_item_id, module_key, source_type) where order_item_id is not null;
create trigger entitlement_sources_touch before update on public.entitlement_sources
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 計算：某商家某功能「目前」的有效期間
--   1. 今天有效的來源 → 從中取最早開始日、最晚到期日（有任一筆不到期＝不到期），再把「接得上」的後續來源串起來
--   2. 今天沒有有效來源、但有之後才開始的 → 寫入下一段期間（第一階段的 starts_on 會讓功能在那天才開）
--   3. 都過期了 → 保留最後到期日（畫面顯示「已到期」）
--   4. 全部被取消 → 停用（suspended）
-- ---------------------------------------------------------------------
create or replace function public.entitlement_window(p_tenant uuid, p_module text, p_day date)
returns table (state text, starts_on date, expires_on date) language plpgsql stable security definer set search_path = public as $$
declare v_start date; v_end date; v_forever boolean; v_changed boolean; r record;
begin
  if not exists (select 1 from public.entitlement_sources s where s.tenant_id = p_tenant and s.module_key = p_module) then
    return;   -- 沒有任何來源：不動第一階段的資料
  end if;
  if not exists (select 1 from public.entitlement_sources s where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active') then
    return query select 'suspended'::text, null::date, (select max(s.expires_on) from public.entitlement_sources s where s.tenant_id = p_tenant and s.module_key = p_module);
    return;
  end if;

  select min(s.starts_on), bool_or(s.expires_on is null), max(s.expires_on) into v_start, v_forever, v_end
  from public.entitlement_sources s
  where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active'
    and s.starts_on <= p_day and (s.expires_on is null or s.expires_on >= p_day);

  if v_start is null then
    -- 今天沒有有效來源：找下一段
    select s.starts_on, s.expires_on is null, s.expires_on into v_start, v_forever, v_end
    from public.entitlement_sources s
    where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active' and s.starts_on > p_day
    order by s.starts_on, s.expires_on desc nulls first limit 1;
    if v_start is null then
      -- 全部過期
      return query select 'active'::text,
        (select min(s.starts_on) from public.entitlement_sources s where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active'),
        (select max(s.expires_on) from public.entitlement_sources s where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active');
      return;
    end if;
  end if;

  -- 串接：之後的來源只要在「目前到期日的隔天」以前開始，就接上去
  if not v_forever then
    loop
      v_changed := false;
      for r in select s.starts_on, s.expires_on from public.entitlement_sources s
               where s.tenant_id = p_tenant and s.module_key = p_module and s.status = 'active'
                 and s.starts_on <= v_end + 1 and (s.expires_on is null or s.expires_on > v_end) loop
        if r.expires_on is null then v_forever := true; else v_end := greatest(v_end, r.expires_on); end if;
        v_changed := true;
      end loop;
      exit when not v_changed or v_forever;
    end loop;
  end if;
  return query select 'active'::text, v_start, case when v_forever then null else v_end end;
end $$;

-- 重新計算某商家所有功能（依賴的功能先算；依賴不成立 → 停用）
create or replace function public.recompute_tenant_entitlements(p_tenant uuid)
returns void language plpgsql security definer set search_path = public as $$
declare m record; w record; v_day date := (now() at time zone 'Asia/Taipei')::date; v_dep text; v_ok boolean;
begin
  for m in select key, depends_on from public.modules order by coalesce(array_length(depends_on, 1), 0), sort_order loop
    select * into w from public.entitlement_window(p_tenant, m.key, v_day);
    if w.state is null then continue; end if;
    v_ok := w.state = 'active';
    if v_ok then
      foreach v_dep in array m.depends_on loop
        if not public.module_active(p_tenant, v_dep) then v_ok := false; end if;
      end loop;
    end if;
    insert into public.tenant_entitlements (tenant_id, module_key, status, starts_on, expires_on, note)
    values (p_tenant, m.key, case when v_ok then 'active' else 'suspended' end, coalesce(w.starts_on, v_day), w.expires_on,
            case when w.state = 'active' and not v_ok then '依賴的功能未開通' else '依授權來源自動計算' end)
    on conflict (tenant_id, module_key) do update
      set status = excluded.status, starts_on = excluded.starts_on, expires_on = excluded.expires_on, note = excluded.note;
  end loop;
end $$;

create or replace function public.trg_entitlement_sources_recompute()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.recompute_tenant_entitlements(coalesce(new.tenant_id, old.tenant_id));
  return null;
end $$;
create trigger entitlement_sources_recompute after insert or update on public.entitlement_sources
  for each row execute function public.trg_entitlement_sources_recompute();

-- ---------------------------------------------------------------------
-- 收款確認後自動開通：我們公司（tenant 0）的案件付清，且已指定「要開通的商家」
--   一次付清、沒有服務期間 → 買斷（不到期）
--   一次付清、有服務期間   → 買斷，期限＝服務期間
--   月費／年費             → 訂閱一個月／一年
--   組合商品               → 來源類型「組合」
--   試用天數 → 先有一段試用，付費期間接在試用後面；贈送天數 → 接在付費期間後面
-- ---------------------------------------------------------------------
create or replace function public.grant_order_entitlements(p_order uuid)
returns int language plpgsql security definer set search_path = public as $$
declare o record; it record; v_mod text; v_start date; v_paid_start date; v_end date; v_type text; v_n int := 0; v_rows int;
begin
  select * into o from public.orders where id = p_order;
  if o is null or o.status <> 'paid' or o.buyer_tenant_id is null then return 0; end if;
  if not public.is_platform_tenant(o.tenant_id) then return 0; end if;   -- 只有我們公司賣出的訂單會開通功能
  v_start := coalesce(o.service_start, (o.paid_at at time zone 'Asia/Taipei')::date, (now() at time zone 'Asia/Taipei')::date);

  for it in select * from public.order_items where order_id = o.id and cardinality(modules) > 0 loop
    v_type := case when it.kind = 'bundle' then 'bundle' when it.billing in ('monthly','yearly') then 'subscription' else 'purchase' end;
    v_paid_start := v_start + it.trial_days;
    v_end := case
      when it.billing = 'monthly' then (v_paid_start + make_interval(months => it.quantity))::date - 1
      when it.billing = 'yearly'  then (v_paid_start + make_interval(years => it.quantity))::date - 1
      when it.service_months is not null then (v_paid_start + make_interval(months => it.service_months))::date - 1
      else null end;
    foreach v_mod in array it.modules loop
      if it.trial_days > 0 then
        insert into public.entitlement_sources (tenant_id, module_key, source_type, starts_on, expires_on, order_id, order_item_id, note)
        values (o.buyer_tenant_id, v_mod, 'trial', v_start, v_paid_start - 1, o.id, it.id, it.name || ' 試用')
        on conflict (order_item_id, module_key, source_type) where order_item_id is not null do nothing;
      end if;
      insert into public.entitlement_sources (tenant_id, module_key, source_type, starts_on, expires_on, order_id, order_item_id, note)
      values (o.buyer_tenant_id, v_mod, v_type, v_paid_start, v_end, o.id, it.id, it.name || '（' || o.code || '）')
      on conflict (order_item_id, module_key, source_type) where order_item_id is not null do nothing;
      get diagnostics v_rows = row_count; v_n := v_n + v_rows;
      if it.gift_days > 0 and v_end is not null then
        insert into public.entitlement_sources (tenant_id, module_key, source_type, starts_on, expires_on, order_id, order_item_id, note)
        values (o.buyer_tenant_id, v_mod, 'gift', v_end + 1, v_end + it.gift_days, o.id, it.id, it.name || ' 加送 ' || it.gift_days || ' 天')
        on conflict (order_item_id, module_key, source_type) where order_item_id is not null do nothing;
      end if;
    end loop;
  end loop;
  return v_n;
end $$;
revoke execute on function public.grant_order_entitlements(uuid) from anon, authenticated, public;

create or replace function public.trg_orders_grant()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'paid' and new.buyer_tenant_id is not null
     and (old.status is distinct from 'paid' or old.buyer_tenant_id is distinct from new.buyer_tenant_id) then
    perform public.grant_order_entitlements(new.id);
  end if;
  return null;
end $$;
create trigger orders_grant after update of status, buyer_tenant_id on public.orders
  for each row execute function public.trg_orders_grant();

-- 我們公司的案件指定「要開通的商家」：只有平台管理員、只限我們公司的案件
create or replace function public.set_order_buyer(p_order uuid, p_buyer uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  select * into o from public.orders where id = p_order for update;
  if o is null or not public.is_platform_tenant(o.tenant_id) or not public.can_use_module(o.tenant_id, 'order') or not public.is_platform_admin() then
    raise exception '沒有權限' using errcode = '42501';
  end if;
  if o.buyer_tenant_id is not null and o.buyer_tenant_id <> p_buyer and exists (select 1 from public.entitlement_sources where order_id = o.id) then
    raise exception '這筆案件已經開通給其他商家，不能改';
  end if;
  if p_buyer = o.tenant_id or not exists (select 1 from public.tenants where id = p_buyer) then raise exception '商家不正確'; end if;
  update public.orders set buyer_tenant_id = p_buyer where id = p_order;
end $$;

-- 平台管理員手動開通／關閉（取代第一階段直接改 tenant_entitlements）：
--   開通＝一筆「手動」來源（到期日可改）；關閉＝取消手動來源，其他來源（買斷、訂閱…）不受影響
create or replace function public.set_manual_entitlement(p_tenant uuid, p_module text, p_enabled boolean, p_expires date, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  select id into v_id from public.entitlement_sources
   where tenant_id = p_tenant and module_key = p_module and source_type = 'manual' and status = 'active'
   order by created_at desc limit 1;
  if p_enabled then
    if v_id is null then
      insert into public.entitlement_sources (tenant_id, module_key, source_type, starts_on, expires_on, note, created_by)
      values (p_tenant, p_module, 'manual', least((now() at time zone 'Asia/Taipei')::date, coalesce(p_expires, (now() at time zone 'Asia/Taipei')::date)), p_expires, coalesce(left(p_note, 200), ''), auth.uid());
    else
      update public.entitlement_sources
         set expires_on = p_expires, note = coalesce(left(p_note, 200), note),
             starts_on = least(starts_on, coalesce(p_expires, starts_on))
       where id = v_id;
    end if;
  else
    update public.entitlement_sources set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = '平台管理員關閉'
     where tenant_id = p_tenant and module_key = p_module and source_type = 'manual' and status = 'active';
    -- 從來沒有來源（第一階段資料）→ 直接停用
    if not exists (select 1 from public.entitlement_sources where tenant_id = p_tenant and module_key = p_module) then
      update public.tenant_entitlements set status = 'suspended' where tenant_id = p_tenant and module_key = p_module;
    end if;
  end if;
end $$;

-- 平台管理員取消任一來源（例：客人退訂某個方案）
create or replace function public.cancel_entitlement_source(p_source uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  update public.entitlement_sources set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(), cancel_reason = coalesce(left(p_reason, 200), '取消')
   where id = p_source and status = 'active';
end $$;

-- 第一階段已存在的授權 → 轉成「手動」來源（只轉一次），之後一律由來源計算
insert into public.entitlement_sources (tenant_id, module_key, source_type, starts_on, expires_on, status, note)
select tenant_id, module_key, 'manual', starts_on, expires_on, case when status = 'suspended' then 'cancelled' else 'active' end, coalesce(note, '第一階段手動開通')
from public.tenant_entitlements e
where not exists (select 1 from public.entitlement_sources s where s.tenant_id = e.tenant_id and s.module_key = e.module_key);

-- 每天凌晨重新計算一次（處理「下一段來源今天才開始」這類跨日情況）
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('recompute-entitlements', '5 16 * * *',   -- 台灣時間 00:05
    $c$select public.recompute_tenant_entitlements(id) from public.tenants$c$);
exception when others then
  raise notice '未啟用 pg_cron（%），改由來源變動時計算', sqlerrm;
end $$;

-- =====================================================================
-- RLS：商家成員可以看自己商家的授權來源（知道功能從哪來、何時到期）；只有平台管理員能新增、取消
-- 寫入一律經過上面的函式
-- =====================================================================
alter table public.entitlement_sources enable row level security;
create policy sources_read on public.entitlement_sources for select to authenticated
  using (public.is_member(tenant_id) or public.is_platform_admin());

revoke all on public.entitlement_sources from anon, authenticated;
grant all on public.entitlement_sources to service_role;
grant select on public.entitlement_sources to authenticated;

revoke execute on function public.set_order_buyer(uuid, uuid), public.set_manual_entitlement(uuid, text, boolean, date, text),
  public.cancel_entitlement_source(uuid, text), public.recompute_tenant_entitlements(uuid), public.entitlement_window(uuid, text, date) from anon, public;
grant execute on function public.set_order_buyer(uuid, uuid), public.set_manual_entitlement(uuid, text, boolean, date, text),
  public.cancel_entitlement_source(uuid, text) to authenticated, service_role;
grant execute on function public.recompute_tenant_entitlements(uuid), public.entitlement_window(uuid, text, date) to service_role;

-- 有效授權只能由來源計算出來：前端（含平台管理員）不能再直接改 tenant_entitlements，一律走上面的函式
revoke insert, update, delete on public.tenant_entitlements from anon, authenticated;
