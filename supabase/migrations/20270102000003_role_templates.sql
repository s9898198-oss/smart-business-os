-- =====================================================================
-- F1-3 新商家預設職務與敏感權限清單（D-058）
--
--   1. 權限清單加上敏感資料的獨立權限：金額、營收、成本、利潤、改價、收款、退款、匯出、刪除、
--      顧客聯絡資料、看全部顧客、員工業績、行銷活動與成效
--   2. role_templates：新商家開通時要建立的預設職務（老闆、店長、副店長、員工、櫃檯、行銷）
--      industry_key 空白＝所有產業的預設；之後產業可以有自己的職務（例：室內設計的設計師、工務）
--   3. install_role_templates(商家)：依模板替「新商家」建立職務。這一步先不接到建立商家流程，
--      F3（職務與權限設定畫面）完成後才接上。
--
-- 既有商家：不建立新職務、不改任何人的權限（老闆、店長、員工三種角色照舊）。
-- 新權限目前沒有任何畫面或資料規則在用，加進清單不會改變誰看得到什麼；
-- F3 開始逐項使用時，會先把既有角色補上「跟現在一樣」的權限，確保既有商家看到的不變。
-- 可重複執行。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 敏感資料權限
-- ---------------------------------------------------------------------
insert into public.permissions (key, name, description) values
  ('finance.amount',    '看金額',             '價格、預約、報價與訂單金額'),
  ('finance.revenue',   '看營收',             '營收、實收與收款統計'),
  ('finance.cost',      '看成本',             '成本、費用與支出'),
  ('finance.profit',    '看利潤',             '毛利、淨利與分潤後收入'),
  ('price.override',    '改價與折扣',         '修改單價、給折扣或改總額'),
  ('payment.collect',   '收款結帳',           '現場結帳、登記收款'),
  ('payment.refund',    '退款',               '退款與作廢收款'),
  ('data.export',       '匯出資料',           '匯出顧客、訂單、報表等資料'),
  ('data.delete',       '刪除資料',           '刪除顧客、單據等資料（封存不受限）'),
  ('customer.contact',  '看顧客聯絡資料',     '電話、Email、LINE、地址'),
  ('customers.all',     '看全部顧客',         '沒有這個權限時，只看自己負責或自己服務過的顧客'),
  ('staff.performance', '看員工業績',         '各員工的服務數、營收與成交'),
  ('campaign.manage',   '管理行銷活動與來源連結', '建立活動、來源連結與追蹤網址'),
  ('campaign.report',   '看行銷成效',         '各來源的詢問、預約、成交與回購')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- 2. 預設職務模板
-- ---------------------------------------------------------------------
create table if not exists public.role_templates (
  id            uuid primary key default gen_random_uuid(),
  industry_key  text references public.industry_templates(key) on delete cascade,   -- null＝所有產業
  key           text not null check (key ~ '^[a-z][a-z0-9_]{1,29}$'),
  name          text not null check (char_length(trim(name)) between 1 and 20),
  rank          int  not null check (rank between 1 and 100),
  store_scope   text not null check (store_scope in ('all','listed')),
  requires_mfa  boolean not null default false,
  grants_all    boolean not null default false,   -- 老闆：授權範圍內全部權限（之後新增的功能也自動有）
  owner_adjusts boolean not null default false,   -- 開通時由老闆勾選權限（副店長）
  description   text not null default '' check (char_length(description) <= 200),
  sort_order    int  not null default 0,
  unique nulls not distinct (industry_key, key)
);
comment on table public.role_templates is '新商家開通時建立的預設職務。既有商家不套用';

create table if not exists public.role_template_permissions (
  template_id    uuid not null references public.role_templates(id) on delete cascade,
  permission_key text not null references public.permissions(key) on delete cascade,
  primary key (template_id, permission_key)
);

alter table public.role_templates enable row level security;
alter table public.role_template_permissions enable row level security;
drop policy if exists role_templates_read on public.role_templates;
create policy role_templates_read on public.role_templates for select to authenticated using (true);
drop policy if exists role_template_permissions_read on public.role_template_permissions;
create policy role_template_permissions_read on public.role_template_permissions for select to authenticated using (true);
revoke all on public.role_templates, public.role_template_permissions from anon, authenticated;
grant select on public.role_templates, public.role_template_permissions to authenticated;
grant all on public.role_templates, public.role_template_permissions to service_role;

-- 商家自己的職務：同一家商家內代號不重複
create unique index if not exists roles_tenant_key on public.roles(tenant_id, key) where tenant_id is not null;

-- 預設六種職務（所有產業共用）。權限是「預設值」，老闆之後可以自己調整
insert into public.role_templates (industry_key, key, name, rank, store_scope, requires_mfa, grants_all, owner_adjusts, description, sort_order) values
  (null, 'owner',          '老闆',   100, 'all',    true,  true,  false, '授權範圍內的全部功能與資料', 10),
  (null, 'store_manager',  '店長',    50, 'listed', false, false, false, '管理自己的門店：預約、顧客、收款、門店營收與員工業績', 20),
  (null, 'deputy_manager', '副店長',  40, 'listed', false, false, true,  '權限由老闆勾選；預設可排約、看顧客、結帳', 30),
  (null, 'staff',          '員工',    10, 'listed', false, false, false, '只看自己與被指派的顧客和工作，看不到金額', 40),
  (null, 'front_desk',     '櫃檯',    20, 'listed', false, false, false, '替所有人排約、接待顧客、結帳收款', 50),
  (null, 'marketing',      '行銷',    20, 'all',    false, false, false, '社群內容、行銷活動與來源連結、行銷成效', 60)
on conflict (industry_key, key) do nothing;

with m(tkey, perms) as (values
  ('store_manager',  array['module.booking','module.booking_page','module.crm','module.order','module.quote','module.catalog','module.line_confirm','module.ai_chat',
                           'booking.all','booking.setup','booking.money','finance.amount','finance.revenue','payment.collect','payment.confirm',
                           'price.override','customer.contact','customers.all','staff.performance','campaign.report','audit.read']),
  ('deputy_manager', array['module.booking','module.booking_page','module.crm','booking.all','finance.amount','payment.collect','customer.contact','customers.all']),
  ('staff',          array['module.booking','module.crm']),
  ('front_desk',     array['module.booking','module.booking_page','module.crm','module.ai_chat','booking.all','finance.amount','payment.collect','customer.contact','customers.all']),
  ('marketing',      array['module.social','module.booking_page','campaign.manage','campaign.report'])
)
insert into public.role_template_permissions (template_id, permission_key)
select t.id, p from m join public.role_templates t on t.industry_key is null and t.key = m.tkey, unnest(m.perms) p
 where exists (select 1 from public.permissions where key = p)
on conflict do nothing;

-- ---------------------------------------------------------------------
-- 3. 替新商家建立預設職務（先不自動執行；F3 接到建立商家流程）
--    已經有的職務不覆蓋（老闆改過的權限會保留）；回傳新建立的職務數
-- ---------------------------------------------------------------------
create or replace function public.install_role_templates(p_tenant uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_ind text; r record; v_role uuid; n int := 0;
begin
  if not (public.is_platform_admin() or auth.role() = 'service_role') then
    raise exception '沒有權限' using errcode = '42501';
  end if;
  select industry_key into v_ind from public.tenants where id = p_tenant;
  if v_ind is null then raise exception '找不到這家商家' using errcode = 'P0002'; end if;
  -- 產業有自己的同名職務時用產業的，否則用通用預設
  for r in
    select distinct on (t.key) t.* from public.role_templates t
     where t.industry_key = v_ind or t.industry_key is null
     order by t.key, (t.industry_key is null)
  loop
    continue when exists (select 1 from public.roles where tenant_id = p_tenant and key = r.key);
    insert into public.roles (tenant_id, key, name, rank, requires_mfa, is_system)
    values (p_tenant, r.key, r.name, r.rank, r.requires_mfa, false) returning id into v_role;
    if r.grants_all then
      insert into public.role_permissions (role_id, permission_key) select v_role, key from public.permissions;
    else
      insert into public.role_permissions (role_id, permission_key)
      select v_role, permission_key from public.role_template_permissions where template_id = r.id;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function public.install_role_templates(uuid) from public, anon;
grant execute on function public.install_role_templates(uuid) to authenticated;
