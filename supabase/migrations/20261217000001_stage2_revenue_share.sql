-- =====================================================================
-- 第二階段 2-5：分潤報表＋合作夥伴後台
--   * 分潤一律從「成交當下的快照」（報價／案件明細的 allocations）計算，之後改分潤比例不影響舊案件。
--   * 只計算、不撥款（撥款與發票在第 9 階段）。
--   * 分潤快照只有「合作夥伴與分潤設定」權限的人看得到；一般員工、店長看不到明細裡的拆帳與分潤。
--   * 合作夥伴用邀請連結建立帳號，登入後只看得到「有分給自己」的那幾項：
--     看不到同一案件裡其他項目（例如系統、AI 功能）的金額，也看不到客人資料。
-- =====================================================================

-- 1) 明細裡的拆帳與分潤快照：不再讓一般登入者直接讀
revoke select on public.quote_items, public.order_items from authenticated;
grant select (id, tenant_id, quote_id, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
              quantity, unit_amount, discount_amount, promotion_name, line_total, modules, sort_order, created_at, deliverables)
  on public.quote_items to authenticated;
grant select (id, tenant_id, order_id, product_id, price_plan_id, name, description, kind, billing, service_months, gift_days, trial_days,
              quantity, unit_amount, discount_amount, promotion_name, line_total, modules, sort_order, created_at, deliverables)
  on public.order_items to authenticated;

-- 合作夥伴的登入帳號只能經由邀請綁定，商家不能自己填
revoke insert on public.partners from authenticated;
grant insert (tenant_id, name, contact, status) on public.partners to authenticated;

-- 2) 分潤計算（與 src/lib/pricing.ts shareAmount 相同：百分比四捨五入；固定金額不超過該項金額）
create or replace function public.share_of(p_amount bigint, p_type text, p_value bigint)
returns bigint language sql immutable as $$
  select case when p_type = 'percent' then round(p_amount::numeric * p_value / 10000)::bigint
              else least(p_amount, p_value) end
$$;
grant execute on function public.share_of(bigint, text, bigint) to authenticated, service_role;

-- 案件的「歸屬日」：有簽約日用簽約日，否則用建立日（台灣時間）
create or replace function public.order_day(o public.orders)
returns date language sql stable as $$
  select coalesce(o.signed_on, (o.created_at at time zone 'Asia/Taipei')::date)
$$;

-- 3) 老闆看的分潤報表：每個案件的每個拆帳項目一列；有分潤的再依合作夥伴展開
create or replace function public.revenue_share_report(p_tenant uuid, p_from date, p_to date)
returns table (
  order_id uuid, order_code text, order_title text, order_day date, order_status text, order_total bigint, paid_total bigint,
  item_name text, product_id uuid, product_name text, amount bigint,
  partner_id uuid, partner_name text, share_type text, share_value bigint, share_amount bigint
) language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.can_use_module(p_tenant, 'order') and public.has_permission(p_tenant, 'revenue.manage')) then
    raise exception '沒有權限' using errcode = '42501';
  end if;
  return query
  select o.id, o.code, o.title, public.order_day(o), o.status, o.total, o.paid_total,
         oi.name, (a->>'product_id')::uuid, a->>'name', (a->>'amount')::bigint,
         (s->>'partner_id')::uuid, s->>'partner_name', s->>'share_type', (s->>'value')::bigint,
         case when s is null or jsonb_typeof(s) = 'null' then null else public.share_of((a->>'amount')::bigint, s->>'share_type', (s->>'value')::bigint) end
  from public.orders o
  join public.order_items oi on oi.order_id = o.id and oi.tenant_id = o.tenant_id
  cross join lateral jsonb_array_elements(oi.allocations) a
  left join lateral jsonb_array_elements(case when jsonb_array_length(coalesce(a->'shares', '[]'::jsonb)) > 0 then a->'shares' else '[null]'::jsonb end) s on true
  where o.tenant_id = p_tenant and o.status <> 'cancelled'
    and public.order_day(o) between p_from and p_to
  order by public.order_day(o), o.code, oi.sort_order, a->>'name', s->>'partner_name';
end $$;

-- 4) 合作夥伴後台：只回傳「分給自己」的項目
create or replace function public.my_partner_shares(p_from date default null, p_to date default null)
returns table (
  tenant_name text, partner_id uuid, partner_name text,
  order_id uuid, order_code text, order_title text, order_day date, order_status text,
  product_name text, amount bigint, share_type text, share_value bigint, share_amount bigint
) language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.mfa_satisfied() then raise exception '請先登入' using errcode = '42501'; end if;
  return query
  select t.name, p.id, p.name,
         o.id, o.code, o.title, public.order_day(o), o.status,
         a->>'name', (a->>'amount')::bigint, s->>'share_type', (s->>'value')::bigint,
         public.share_of((a->>'amount')::bigint, s->>'share_type', (s->>'value')::bigint)
  from public.partners p
  join public.tenants t on t.id = p.tenant_id and t.status in ('trial','active')
  join public.orders o on o.tenant_id = p.tenant_id and o.status <> 'cancelled'
  join public.order_items oi on oi.order_id = o.id and oi.tenant_id = o.tenant_id
  cross join lateral jsonb_array_elements(oi.allocations) a
  cross join lateral jsonb_array_elements(coalesce(a->'shares', '[]'::jsonb)) s
  where p.user_id = auth.uid() and p.status = 'active'
    and (s->>'partner_id')::uuid = p.id
    and (p_from is null or public.order_day(o) >= p_from)
    and (p_to is null or public.order_day(o) <= p_to)
  order by public.order_day(o) desc, o.code, a->>'name';
end $$;

-- 登入者是不是某家的合作夥伴（給「選擇工作區」頁面用）
create or replace function public.my_partner_workspaces()
returns table (partner_id uuid, partner_name text, tenant_name text)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, t.name from public.partners p join public.tenants t on t.id = p.tenant_id and t.status in ('trial','active')
  where p.user_id = auth.uid() and p.status = 'active' and public.mfa_satisfied()
  order by t.name, p.name
$$;

revoke execute on function public.revenue_share_report(uuid, date, date), public.my_partner_shares(date, date),
  public.my_partner_workspaces(), public.order_day(public.orders) from anon, public;
grant execute on function public.revenue_share_report(uuid, date, date), public.my_partner_shares(date, date),
  public.my_partner_workspaces() to authenticated, service_role;
grant execute on function public.order_day(public.orders) to authenticated, service_role;

-- 5) 合作夥伴邀請：沿用邀請表，多一個 partner_id（接受邀請時把帳號綁到該合作夥伴）
alter table public.invitations add column if not exists partner_id uuid references public.partners(id) on delete cascade;
alter table public.invitations drop constraint if exists invitations_check;
alter table public.invitations add constraint invitations_check check (
  (tenant_id is not null and role_id is not null and partner_id is null and platform_role is null) or
  (tenant_id is not null and partner_id is not null and role_id is null and platform_role is null) or
  (tenant_id is null and platform_role is not null and role_id is null and partner_id is null)
);
