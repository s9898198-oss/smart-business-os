-- =====================================================================
-- 知識庫（搬遷均祐企業 2026-12-12）
--
--   * 企業知識一條一列：標題、內容、什麼時候用、為什麼這樣決定、後來結果、標籤、來源
--   * 狀態：待確認（draft）／生效中（active）／已停用（retired）。不刪除，停用就好
--   * 「只有老闆看得到」：均祐企業沒有開給業務看的、或敏感等級 L3 以上的知識
--   * 每次改內容自動留一版（knowledge_versions），可以看改過什麼、為什麼改
--   * 員工只看得到生效中、不是只有老闆看的；新增、修改、確認、停用要「管理知識庫」權限（預設只有老闆）
--   * 這一版不接 AI：只是把知識搬進來、可以查、可以改。AI 階段再決定哪些升成平台層知識（D-024）
-- =====================================================================

insert into public.modules (key, name, description, depends_on, sort_order) values
  ('knowledge', '知識庫', '企業知識：決策、經驗、話術、規則（從均祐企業搬來）', '{}', 55)
on conflict (key) do nothing;
-- 功能目錄（PR 20）：歸在「AI 智慧服務」，標成搬遷中的測試功能，平台管理員才能開給我們公司
update public.modules set group_key = 't_ai', dev_status = 'beta', stage_label = '搬遷'
  where key = 'knowledge' and dev_status = 'planned';

insert into public.permissions (key, name, description) values
  ('module.knowledge', '使用知識庫', '查看生效中的企業知識'),
  ('knowledge.manage', '管理知識庫', '新增、修改、確認、停用知識，看得到只有老闆能看的知識（預設只有老闆）')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_key)
select r.id, 'module.knowledge' from public.roles r where r.tenant_id is null and r.key in ('owner','manager','staff')
on conflict do nothing;
insert into public.role_permissions (role_id, permission_key)
select r.id, 'knowledge.manage' from public.roles r where r.tenant_id is null and r.key = 'owner'
on conflict do nothing;

create table public.knowledge_items (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  code          text not null default '' check (char_length(code) <= 60),           -- 均祐企業的編號（例：KN-PRICING-001）
  title         text not null check (char_length(trim(title)) between 1 and 200),
  content       text not null check (char_length(trim(content)) between 1 and 8000),
  applies_when  text not null default '' check (char_length(applies_when) <= 1000),  -- 什麼時候用
  rationale     text not null default '' check (char_length(rationale) <= 2000),     -- 當時為什麼這樣決定
  outcome       text not null default '' check (char_length(outcome) <= 2000),       -- 後來結果（不知道就空白）
  origin        text not null default 'user_decision' check (origin in ('user_decision','user_idea','user_experience','ai_suggestion','customer_reaction')),
  status        text not null default 'draft' check (status in ('draft','active','retired')),
  verification  text not null default 'unverified' check (verification in ('unverified','observed','verified')),
  owner_only    boolean not null default false,
  tags          text[] not null default '{}' check (cardinality(tags) <= 20),
  sources       jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  confidence    int check (confidence is null or confidence between 0 and 100),
  version       int not null default 1,
  legacy_ref    text not null default '' check (char_length(legacy_ref) <= 100),
  created_by    uuid references auth.users(id),
  updated_by    uuid references auth.users(id),
  approved_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index knowledge_items_legacy on public.knowledge_items(tenant_id, legacy_ref) where legacy_ref <> '';
create index knowledge_items_list on public.knowledge_items(tenant_id, status, updated_at desc);
create index knowledge_items_tags on public.knowledge_items using gin (tags);
create index knowledge_items_title_trgm on public.knowledge_items using gin (title extensions.gin_trgm_ops);
create index knowledge_items_content_trgm on public.knowledge_items using gin (content extensions.gin_trgm_ops);

create table public.knowledge_versions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  item_id       uuid not null,
  version       int not null,
  snapshot      jsonb not null,
  change_reason text not null default '' check (char_length(change_reason) <= 300),
  changed_by    uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  unique (item_id, version),
  foreign key (tenant_id, item_id) references public.knowledge_items(tenant_id, id) on delete cascade
);

-- 改了內容就留一版（舊內容存起來、版本號 +1）；只改狀態不算新版本
create or replace function public.knowledge_keep_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.title, new.content, new.applies_when, new.rationale, new.outcome, new.tags, new.origin, new.verification, new.owner_only)
     is distinct from (old.title, old.content, old.applies_when, old.rationale, old.outcome, old.tags, old.origin, old.verification, old.owner_only) then
    insert into public.knowledge_versions (tenant_id, item_id, version, snapshot, change_reason, changed_by)
    values (old.tenant_id, old.id, old.version,
            jsonb_build_object('title', old.title, 'content', old.content, 'applies_when', old.applies_when, 'rationale', old.rationale,
                               'outcome', old.outcome, 'tags', to_jsonb(old.tags), 'origin', old.origin, 'verification', old.verification, 'owner_only', old.owner_only),
            left(coalesce(current_setting('bos.change_reason', true), ''), 300), coalesce(new.updated_by, auth.uid()))
    on conflict (item_id, version) do nothing;
    new.version := old.version + 1;
  end if;
  if new.status = 'active' and old.status <> 'active' then new.approved_at := now(); end if;
  return new;
end $$;
create trigger knowledge_items_version before update on public.knowledge_items for each row execute function public.knowledge_keep_version();
create trigger knowledge_items_touch before update on public.knowledge_items for each row execute function public.touch_updated_at();

-- 改內容時順便記「為什麼改」（以使用者身分呼叫，RLS 照樣檢查）
create or replace function public.update_knowledge(p_id uuid, p_title text, p_content text, p_applies_when text, p_rationale text, p_outcome text,
  p_tags text[], p_origin text, p_verification text, p_owner_only boolean, p_reason text)
returns int language plpgsql security invoker set search_path = public as $$
declare v int;
begin
  perform set_config('bos.change_reason', left(coalesce(p_reason, ''), 300), true);
  update public.knowledge_items set title = trim(p_title), content = trim(p_content), applies_when = coalesce(p_applies_when, ''),
    rationale = coalesce(p_rationale, ''), outcome = coalesce(p_outcome, ''), tags = coalesce(p_tags, '{}'), origin = p_origin,
    verification = p_verification, owner_only = coalesce(p_owner_only, false), updated_by = auth.uid()
  where id = p_id
  returning version into v;
  if v is null then raise exception '找不到這條知識，或沒有權限修改' using errcode = '42501'; end if;
  return v;
end $$;

alter table public.knowledge_items    enable row level security;
alter table public.knowledge_versions enable row level security;

-- 看得到：可用知識庫；員工只看生效中、不是只有老闆看的
create policy knowledge_read on public.knowledge_items for select to authenticated
  using (public.can_use_module(tenant_id, 'knowledge') and public.has_permission(tenant_id, 'module.knowledge')
         and (public.has_permission(tenant_id, 'knowledge.manage') or (status = 'active' and not owner_only)));
create policy knowledge_insert on public.knowledge_items for insert to authenticated
  with check (public.can_use_module(tenant_id, 'knowledge') and public.has_permission(tenant_id, 'knowledge.manage') and created_by = auth.uid());
create policy knowledge_update on public.knowledge_items for update to authenticated
  using (public.can_use_module(tenant_id, 'knowledge') and public.has_permission(tenant_id, 'knowledge.manage'))
  with check (public.can_use_module(tenant_id, 'knowledge') and public.has_permission(tenant_id, 'knowledge.manage'));
create policy knowledge_versions_read on public.knowledge_versions for select to authenticated
  using (public.can_use_module(tenant_id, 'knowledge') and public.has_permission(tenant_id, 'knowledge.manage'));

revoke all on public.knowledge_items, public.knowledge_versions from anon, authenticated;
grant all on public.knowledge_items, public.knowledge_versions to service_role;
grant select on public.knowledge_items, public.knowledge_versions to authenticated;
grant insert (tenant_id, title, content, applies_when, rationale, outcome, origin, status, verification, owner_only, tags, created_by, updated_by)
  on public.knowledge_items to authenticated;
grant update (title, content, applies_when, rationale, outcome, origin, status, verification, owner_only, tags, updated_by)
  on public.knowledge_items to authenticated;
revoke execute on function public.update_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text) from anon, public;
grant execute on function public.update_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text) to authenticated;
revoke execute on function public.knowledge_keep_version() from anon, authenticated, public;
