-- =====================================================================
-- 企業知識庫（總平台，搬遷均祐企業 2026-12-12）
--
-- 業主 12/12：知識庫留給我們自己，放在企業總平台，叫「企業知識庫」。
--   * 平台層資料（D-024、D-032）：沒有 tenant_id，商家身分一律讀不到、寫不到
--   * 企業知識一條一列：標題、內容、什麼時候用、為什麼這樣決定、後來結果、標籤、來源
--   * 狀態：待確認（draft）／生效中（active）／已停用（retired）。不刪除，停用就好
--   * 「機密」：均祐企業沒有開給業務看的、或敏感等級 L3 以上的知識，只有平台負責人（owner）看得到
--   * 平台負責人：看全部、新增、修改、確認、停用、看歷史版本
--     其他平台管理員：只看生效中、不是機密的
--   * 每次改內容自動留一版（platform_knowledge_versions），可以看改過什麼、為什麼改
--   * 這一版不接 AI：只是把知識搬進來、可以查、可以改
-- =====================================================================

-- ---------------------------------------------------------------------
-- 如果先前已經執行過舊版 deploy/22（放在商家裡的「知識庫」）：
--   舊表還沒有資料 → 拿掉舊表、舊功能與權限（含已開通的紀錄）
--   舊表已經有資料 → 全部保留不動，只提示，請通知 Claude 處理
-- 沒執行過舊版的話，這一段什麼都不做。
-- ---------------------------------------------------------------------
do $$
declare has_rows boolean := false;
begin
  if to_regclass('public.knowledge_items') is not null then
    execute 'select exists (select 1 from public.knowledge_items)' into has_rows;
  end if;
  if has_rows then
    raise notice '舊版知識庫（商家裡的）已經有資料，這次保留不動，請通知 Claude 處理';
    return;
  end if;
  drop table if exists public.knowledge_versions;
  drop table if exists public.knowledge_items;
  drop function if exists public.update_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text);
  drop function if exists public.knowledge_keep_version();
  if exists (select 1 from public.modules where key = 'knowledge') then
    delete from public.entitlement_sources where module_key = 'knowledge';
    delete from public.tenant_entitlements where module_key = 'knowledge';
    delete from public.module_test_records where module_key = 'knowledge';
    delete from public.product_modules where module_key = 'knowledge';
    delete from public.modules where key = 'knowledge';
  end if;
  delete from public.permissions where key in ('module.knowledge', 'knowledge.manage');  -- 角色上的權限會一起拿掉
end $$;

-- 平台負責人（owner）：比平台管理員多一層，看得到機密知識、可以修改
create or replace function public.is_platform_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.platform_staff
    where user_id = auth.uid() and platform_role = 'owner'
  ) and public.mfa_satisfied()
$$;
revoke execute on function public.is_platform_owner() from anon, public;
grant execute on function public.is_platform_owner() to authenticated, service_role;

create table public.platform_knowledge_items (
  id            uuid primary key default gen_random_uuid(),
  code          text not null default '' check (char_length(code) <= 60),           -- 均祐企業的編號（例：KN-PRICING-001）
  title         text not null check (char_length(trim(title)) between 1 and 200),
  content       text not null check (char_length(trim(content)) between 1 and 8000),
  applies_when  text not null default '' check (char_length(applies_when) <= 1000),  -- 什麼時候用
  rationale     text not null default '' check (char_length(rationale) <= 2000),     -- 當時為什麼這樣決定
  outcome       text not null default '' check (char_length(outcome) <= 2000),       -- 後來結果（不知道就空白）
  origin        text not null default 'user_decision' check (origin in ('user_decision','user_idea','user_experience','ai_suggestion','customer_reaction')),
  status        text not null default 'draft' check (status in ('draft','active','retired')),
  verification  text not null default 'unverified' check (verification in ('unverified','observed','verified')),
  owner_only    boolean not null default false,                                       -- 機密：只有平台負責人看得到
  tags          text[] not null default '{}' check (cardinality(tags) <= 20),
  sources       jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  confidence    int check (confidence is null or confidence between 0 and 100),
  version       int not null default 1,
  legacy_ref    text not null default '' check (char_length(legacy_ref) <= 100),
  created_by    uuid references auth.users(id),
  updated_by    uuid references auth.users(id),
  approved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index platform_knowledge_legacy on public.platform_knowledge_items(legacy_ref) where legacy_ref <> '';
create index platform_knowledge_list on public.platform_knowledge_items(status, updated_at desc);
create index platform_knowledge_tags on public.platform_knowledge_items using gin (tags);
create index platform_knowledge_title_trgm on public.platform_knowledge_items using gin (title extensions.gin_trgm_ops);
create index platform_knowledge_content_trgm on public.platform_knowledge_items using gin (content extensions.gin_trgm_ops);

create table public.platform_knowledge_versions (
  id            uuid primary key default gen_random_uuid(),
  item_id       uuid not null references public.platform_knowledge_items(id) on delete cascade,
  version       int not null,
  snapshot      jsonb not null,
  change_reason text not null default '' check (char_length(change_reason) <= 300),
  changed_by    uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  unique (item_id, version)
);

-- 改了內容就留一版（舊內容存起來、版本號 +1）；只改狀態不算新版本
create or replace function public.platform_knowledge_keep_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.title, new.content, new.applies_when, new.rationale, new.outcome, new.tags, new.origin, new.verification, new.owner_only)
     is distinct from (old.title, old.content, old.applies_when, old.rationale, old.outcome, old.tags, old.origin, old.verification, old.owner_only) then
    insert into public.platform_knowledge_versions (item_id, version, snapshot, change_reason, changed_by)
    values (old.id, old.version,
            jsonb_build_object('title', old.title, 'content', old.content, 'applies_when', old.applies_when, 'rationale', old.rationale,
                               'outcome', old.outcome, 'tags', to_jsonb(old.tags), 'origin', old.origin, 'verification', old.verification, 'owner_only', old.owner_only),
            left(coalesce(current_setting('bos.change_reason', true), ''), 300), coalesce(new.updated_by, auth.uid()))
    on conflict (item_id, version) do nothing;
    new.version := old.version + 1;
  end if;
  if new.status = 'active' and old.status <> 'active' then new.approved_at := now(); end if;
  return new;
end $$;
create trigger platform_knowledge_version before update on public.platform_knowledge_items for each row execute function public.platform_knowledge_keep_version();
create trigger platform_knowledge_touch before update on public.platform_knowledge_items for each row execute function public.touch_updated_at();

-- 改內容時順便記「為什麼改」（以使用者身分呼叫，RLS 照樣檢查）
create or replace function public.update_platform_knowledge(p_id uuid, p_title text, p_content text, p_applies_when text, p_rationale text, p_outcome text,
  p_tags text[], p_origin text, p_verification text, p_owner_only boolean, p_reason text)
returns int language plpgsql security invoker set search_path = public as $$
declare v int;
begin
  perform set_config('bos.change_reason', left(coalesce(p_reason, ''), 300), true);
  update public.platform_knowledge_items set title = trim(p_title), content = trim(p_content), applies_when = coalesce(p_applies_when, ''),
    rationale = coalesce(p_rationale, ''), outcome = coalesce(p_outcome, ''), tags = coalesce(p_tags, '{}'), origin = p_origin,
    verification = p_verification, owner_only = coalesce(p_owner_only, false), updated_by = auth.uid()
  where id = p_id
  returning version into v;
  if v is null then raise exception '找不到這條知識，或沒有權限修改' using errcode = '42501'; end if;
  return v;
end $$;

alter table public.platform_knowledge_items    enable row level security;
alter table public.platform_knowledge_versions enable row level security;

-- 只有平台管理員；其他平台管理員只看生效中、不是機密的。商家身分（不論老闆、員工）沒有任何規則可以通過
create policy platform_knowledge_read on public.platform_knowledge_items for select to authenticated
  using (public.is_platform_owner() or (public.is_platform_admin() and status = 'active' and not owner_only));
create policy platform_knowledge_insert on public.platform_knowledge_items for insert to authenticated
  with check (public.is_platform_owner() and created_by = auth.uid());
create policy platform_knowledge_update on public.platform_knowledge_items for update to authenticated
  using (public.is_platform_owner()) with check (public.is_platform_owner());
create policy platform_knowledge_versions_read on public.platform_knowledge_versions for select to authenticated
  using (public.is_platform_owner());

revoke all on public.platform_knowledge_items, public.platform_knowledge_versions from anon, authenticated;
grant all on public.platform_knowledge_items, public.platform_knowledge_versions to service_role;
grant select on public.platform_knowledge_items, public.platform_knowledge_versions to authenticated;
grant insert (title, content, applies_when, rationale, outcome, origin, status, verification, owner_only, tags, created_by, updated_by)
  on public.platform_knowledge_items to authenticated;
grant update (title, content, applies_when, rationale, outcome, origin, status, verification, owner_only, tags, updated_by)
  on public.platform_knowledge_items to authenticated;
revoke execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text) from anon, public;
grant execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text) to authenticated;
revoke execute on function public.platform_knowledge_keep_version() from anon, authenticated, public;
