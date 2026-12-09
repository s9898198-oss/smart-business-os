-- =====================================================================
-- 產業選項擴充：新增「廣告行銷／社群經營」與「其他（自行輸入）」
-- 選「其他」時，商家必須填自訂產業名稱（tenants.industry_custom）
-- =====================================================================

insert into public.industry_templates (key, name, sort_order, config) values
  ('marketing_social', '廣告行銷／社群經營', 40, '{"resource_label":"負責人","customer_label":"客戶"}'),
  ('other',            '其他（自行輸入）',   999, '{"resource_label":"資源","customer_label":"客戶"}')
on conflict (key) do nothing;

alter table public.tenants
  add column if not exists industry_custom text
    check (industry_custom is null or char_length(trim(industry_custom)) between 1 and 40);

alter table public.tenants
  drop constraint if exists tenants_industry_custom_required;
alter table public.tenants
  add constraint tenants_industry_custom_required
    check (industry_key <> 'other' or industry_custom is not null);

-- 新欄位沿用原本的權限：登入者可讀（RLS 過濾），只有平台（伺服器）可寫
grant select (industry_custom) on public.tenants to authenticated;
grant all on public.tenants to service_role;
