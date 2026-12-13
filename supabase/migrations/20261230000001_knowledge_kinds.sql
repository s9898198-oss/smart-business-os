-- =====================================================================
-- 知識庫分類型（D-052 提案 A，業主 2026-12-13 同意）
--
-- 平台層知識分三種（第四種「商家專屬」之後放在有 tenant_id 的表，第 8 階段）：
--   own_business＝自有企業知識：依我們自己的事業分（廣告行銷公司、品牌形象網站、BOS 系統事業），不得給其他商家的 AI
--   general     ＝通用商業知識：跨產業的消費心理、銷售邏輯…（平台核心資產，商家看不到原文）
--   industry    ＝產業知識：對應產業範本（industry_templates）
-- 另加「可給 AI 使用」開關，預設關閉。
--
-- 現有知識全部標成「自有企業－廣告行銷公司」、AI 關閉；不自動轉成通用或產業（業主要求）。
-- 改類型、事業、產業、AI 開關都只有平台負責人能做，並且留歷史版本。
-- 這次只是分類與權限欄位，AI 還沒有讀任何知識（AI 讀取規則在第 8 階段，透過資料庫函式依類型過濾）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 我們自己的事業（不是商家）。tenant_id＝這個事業在 BOS 裡用的工作區（之後 AI 只有那個工作區能用它的知識）
-- ---------------------------------------------------------------------
create table if not exists public.own_businesses (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,29}$'),
  name        text not null check (char_length(trim(name)) between 1 and 40),
  tenant_id   uuid references public.tenants(id) on delete set null,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now()
);
alter table public.own_businesses enable row level security;
drop policy if exists own_businesses_read on public.own_businesses;
create policy own_businesses_read on public.own_businesses for select to authenticated using (public.is_platform_admin());
revoke all on public.own_businesses from anon, authenticated;
grant select on public.own_businesses to authenticated;
grant all on public.own_businesses to service_role;

insert into public.own_businesses (key, name, sort_order) values
  ('ad_marketing', '廣告行銷公司', 10),
  ('brand_web',    '品牌形象網站', 20),
  ('bos_system',   'BOS 系統事業', 30)
on conflict (key) do nothing;
-- 廣告行銷公司＝目前「我們公司」那個工作區
update public.own_businesses set tenant_id = (select id from public.tenants where is_platform limit 1)
 where key = 'ad_marketing' and tenant_id is null;

-- ---------------------------------------------------------------------
-- 知識類型欄位
-- business_key 預設 ad_marketing：舊資料、均祐企業匯入都屬於廣告行銷公司
-- ---------------------------------------------------------------------
alter table public.platform_knowledge_items
  add column if not exists kind         text not null default 'own_business',
  add column if not exists business_key text default 'ad_marketing' references public.own_businesses(key),
  add column if not exists industry_key text references public.industry_templates(key),
  add column if not exists ai_usable    boolean not null default false;

alter table public.platform_knowledge_items drop constraint if exists platform_knowledge_kind_check;
alter table public.platform_knowledge_items add constraint platform_knowledge_kind_check
  check (kind in ('own_business','general','industry'));
-- 自有企業一定要有所屬事業；產業知識一定要有產業；其他欄位不能亂填
alter table public.platform_knowledge_items drop constraint if exists platform_knowledge_kind_fields;
alter table public.platform_knowledge_items add constraint platform_knowledge_kind_fields check (
  (kind = 'own_business' and business_key is not null and industry_key is null) or
  (kind = 'general'      and business_key is null     and industry_key is null) or
  (kind = 'industry'     and business_key is null     and industry_key is not null)
);
-- 機密知識只能是自有企業（避免機密被設成跨商家共用）
alter table public.platform_knowledge_items drop constraint if exists platform_knowledge_secret_own;
alter table public.platform_knowledge_items add constraint platform_knowledge_secret_own
  check (not owner_only or kind = 'own_business');

create index if not exists platform_knowledge_kind on public.platform_knowledge_items(kind, business_key, industry_key, status);

-- 現有資料：全部自有企業－廣告行銷公司、AI 關閉（不算改內容、不加版本、不動更新時間）
alter table public.platform_knowledge_items disable trigger platform_knowledge_touch;
alter table public.platform_knowledge_items disable trigger platform_knowledge_version;
update public.platform_knowledge_items
   set kind = 'own_business', business_key = 'ad_marketing', industry_key = null, ai_usable = false
 where business_key is null or kind <> 'own_business' or ai_usable;
alter table public.platform_knowledge_items enable trigger platform_knowledge_version;
alter table public.platform_knowledge_items enable trigger platform_knowledge_touch;

-- ---------------------------------------------------------------------
-- 版本：類型、事業、產業、AI 開關改了也要留一版
-- ---------------------------------------------------------------------
create or replace function public.platform_knowledge_keep_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.title, new.content, new.applies_when, new.rationale, new.outcome, new.tags, new.origin, new.verification, new.owner_only,
      new.kind, new.business_key, new.industry_key, new.ai_usable)
     is distinct from (old.title, old.content, old.applies_when, old.rationale, old.outcome, old.tags, old.origin, old.verification, old.owner_only,
      old.kind, old.business_key, old.industry_key, old.ai_usable) then
    insert into public.platform_knowledge_versions (item_id, version, snapshot, change_reason, changed_by)
    values (old.id, old.version,
            jsonb_build_object('title', old.title, 'content', old.content, 'applies_when', old.applies_when, 'rationale', old.rationale,
                               'outcome', old.outcome, 'tags', to_jsonb(old.tags), 'origin', old.origin, 'verification', old.verification, 'owner_only', old.owner_only,
                               'kind', old.kind, 'business_key', old.business_key, 'industry_key', old.industry_key, 'ai_usable', old.ai_usable),
            left(coalesce(current_setting('bos.change_reason', true), ''), 300), coalesce(new.updated_by, auth.uid()))
    on conflict (item_id, version) do nothing;
    new.version := old.version + 1;
  end if;
  if new.status = 'active' and old.status <> 'active' then new.approved_at := now(); end if;
  return new;
end $$;
revoke execute on function public.platform_knowledge_keep_version() from anon, authenticated, public;

-- ---------------------------------------------------------------------
-- 修改：一起存類型（以使用者身分執行，RLS 照樣只讓平台負責人改）
-- ---------------------------------------------------------------------
-- 舊的 13 個參數版本保留（其他程式還在用）：不動類型欄位，只改內容
create or replace function public.update_platform_knowledge(p_id uuid, p_title text, p_content text, p_applies_when text, p_rationale text, p_outcome text,
  p_tags text[], p_origin text, p_verification text, p_owner_only boolean, p_reason text, p_company text, p_category text,
  p_kind text, p_business text, p_industry text, p_ai_usable boolean)
returns int language plpgsql security invoker set search_path = public as $$
declare v int;
begin
  perform set_config('bos.change_reason', left(coalesce(p_reason, ''), 300), true);
  update public.platform_knowledge_items set title = trim(p_title), content = trim(p_content), applies_when = coalesce(p_applies_when, ''),
    rationale = coalesce(p_rationale, ''), outcome = coalesce(p_outcome, ''), tags = coalesce(p_tags, '{}'), origin = p_origin,
    verification = p_verification, owner_only = coalesce(p_owner_only, false), company = left(trim(coalesce(p_company, '')), 80),
    category = left(trim(coalesce(p_category, '')), 40),
    kind = p_kind,
    business_key = case when p_kind = 'own_business' then p_business end,
    industry_key = case when p_kind = 'industry' then p_industry end,
    ai_usable = coalesce(p_ai_usable, false),
    updated_by = auth.uid()
  where id = p_id
  returning version into v;
  if v is null then raise exception '找不到這條知識，或沒有權限修改' using errcode = '42501'; end if;
  return v;
end $$;
revoke execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text, text, text, text, text, text, boolean) from anon, public;
grant execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text, text, text, text, text, text, boolean) to authenticated;

-- 新欄位：沿用原本的欄位權限（只有平台負責人通得過 RLS）
grant insert (kind, business_key, industry_key, ai_usable) on public.platform_knowledge_items to authenticated;
grant update (kind, business_key, industry_key, ai_usable) on public.platform_knowledge_items to authenticated;
