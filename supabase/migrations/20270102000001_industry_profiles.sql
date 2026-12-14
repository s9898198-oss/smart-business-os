-- =====================================================================
-- F1-1 產業設定檔：格式檢查、模板版本、主行業＋兼營、經營規模（D-055、D-056、D-062）
--
--   1. 產業設定檔只收認得的設定項目，內容格式也檢查（打錯字、亂填會被擋下並說明原因）
--   2. industry_template_versions：模板每改一次設定就存成新的一版，舊版不能改、不會消失
--   3. tenant_industries：一家商家＝一個主行業＋零到多個兼營業務，各自記錄細類與「用第幾版模板」
--      模板更新不會自動套到已開通的商家；由平台管理員選商家升級，也能退回舊版（D-062）
--   4. tenants.business_scale：一人工作室／個人業務／多人團隊
--
-- 相容性：全部是加法。tenants.industry_key 保留（＝主行業）；現有設定項目（稱呼、home、mobile_tabs）
-- 內容一字不改，部署前的程式照樣能讀。現有商家自動補一筆主行業，固定在第 1 版（＝現在的設定）。
-- 可重複執行。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 設定檔格式檢查
--    第一層只允許這些項目；之後的階段（選單、首頁卡片、自訂欄位）要用新項目時，在這裡一起加上檢查。
-- ---------------------------------------------------------------------
create or replace function public.industry_config_errors(p jsonb)
returns text[] language plpgsql stable set search_path = public as $$
declare
  errs text[] := '{}';
  k text; v jsonb; e jsonb; lists text[] := array['required','recommended','optional']; l text;
  seen text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'object' then return array['設定檔必須是物件']; end if;
  for k, v in select * from jsonb_each(p) loop
    case k
    when 'customer_label', 'resource_label', 'service_label' then
      if jsonb_typeof(v) <> 'string' or char_length(trim(v #>> '{}')) not between 1 and 10 then
        errs := array_append(errs, format('%s 要是 1～10 個字的文字', k));
      end if;
    when 'home' then   -- 既有：首頁類型（目前只有美業）
      if v <> '"beauty"'::jsonb then errs := array_append(errs, 'home 目前只能是 "beauty"'); end if;
    when 'mobile_tabs' then   -- 既有：手機底部分頁
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not between 2 and 5
         or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string' or (x #>> '{}') !~ '^[a-z][a-z0-9_.]{0,29}$') then
        errs := array_append(errs, 'mobile_tabs 要是 2～5 個分頁代號');
      end if;
    when 'subcategories' then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 30 then
        errs := array_append(errs, 'subcategories 要是最多 30 項的清單');
      else
        for e in select * from jsonb_array_elements(v) loop
          if jsonb_typeof(e) <> 'object' or (e - array['key','name','note']) <> '{}'::jsonb
             or coalesce(e->>'key', '') !~ '^[a-z][a-z0-9_]{0,29}$'
             or char_length(trim(coalesce(e->>'name', ''))) not between 1 and 20
             or char_length(coalesce(e->>'note', '')) > 80 then
            errs := array_append(errs, format('細分類格式錯誤：%s（要有 key 小寫英文代號、name 1～20 字）', e::text));
          elsif (e->>'key') = any(seen) then
            errs := array_append(errs, format('細分類代號重複：%s', e->>'key'));
          else
            seen := array_append(seen, (e->>'key'));
          end if;
        end loop;
      end if;
    when 'scales' then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not between 1 and 3
         or exists (select 1 from jsonb_array_elements_text(v) x where x not in ('solo','individual','team'))
         or (select count(distinct x) from jsonb_array_elements_text(v) x) <> jsonb_array_length(v) then
        errs := array_append(errs, 'scales 只能從 solo、individual、team 挑，不可重複');
      end if;
    when 'modules' then
      if jsonb_typeof(v) <> 'object' or (v - lists) <> '{}'::jsonb then
        errs := array_append(errs, 'modules 只能有 required、recommended、optional 三組');
      else
        seen := '{}';
        foreach l in array lists loop
          continue when not v ? l;
          if jsonb_typeof(v->l) <> 'array' then errs := array_append(errs, format('modules.%s 要是清單', l)); continue; end if;
          for e in select * from jsonb_array_elements(v->l) loop
            if jsonb_typeof(e) <> 'string' or not exists (select 1 from public.modules m where m.key = e #>> '{}') then
              errs := array_append(errs, format('modules.%s 有不存在的功能：%s', l, e::text));
            elsif (e #>> '{}') = any(seen) then
              errs := array_append(errs, format('功能 %s 重複列在必要／建議／可選', e #>> '{}'));
            else
              seen := array_append(seen, (e #>> '{}'));
            end if;
          end loop;
        end loop;
      end if;
    else
      errs := array_append(errs, format('不認得的設定項目：%s', k));
    end case;
  end loop;
  return errs;
end $$;

create or replace function public.industry_config_guard()
returns trigger language plpgsql set search_path = public as $$
declare errs text[] := public.industry_config_errors(new.config);
begin
  if cardinality(errs) > 0 then
    raise exception '產業設定檔格式錯誤：%', array_to_string(errs, '；') using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists industry_templates_config_guard on public.industry_templates;
create trigger industry_templates_config_guard before insert or update of config on public.industry_templates
  for each row execute function public.industry_config_guard();

-- ---------------------------------------------------------------------
-- 2. 模板版本：建立後不能改，只能新增下一版
-- ---------------------------------------------------------------------
create table if not exists public.industry_template_versions (
  template_key text not null references public.industry_templates(key) on delete cascade,
  version      int  not null check (version >= 1),
  config       jsonb not null,
  note         text not null default '' check (char_length(note) <= 200),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  primary key (template_key, version)
);
comment on table public.industry_template_versions is '產業模板的每一版設定。已開通的商家固定在自己的版本，模板更新不會自動改到他們';
drop trigger if exists industry_template_versions_guard on public.industry_template_versions;
create trigger industry_template_versions_guard before insert on public.industry_template_versions
  for each row execute function public.industry_config_guard();

create or replace function public.industry_template_versions_frozen()
returns trigger language plpgsql as $$
begin
  if new.config is distinct from old.config or new.version <> old.version or new.template_key <> old.template_key then
    raise exception '模板版本建立後不能修改；要改內容請修改模板，系統會存成新的一版' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists industry_template_versions_frozen on public.industry_template_versions;
create trigger industry_template_versions_frozen before update on public.industry_template_versions
  for each row execute function public.industry_template_versions_frozen();

alter table public.industry_template_versions enable row level security;
drop policy if exists template_versions_read on public.industry_template_versions;
create policy template_versions_read on public.industry_template_versions for select to authenticated using (true);
revoke all on public.industry_template_versions from anon, authenticated;
grant select on public.industry_template_versions to authenticated;
grant all on public.industry_template_versions to service_role;

-- 現有設定＝第 1 版（內容不動）
insert into public.industry_template_versions (template_key, version, config, note)
select key, 1, config, '第 1 版：多產業底層建立前的設定' from public.industry_templates
on conflict (template_key, version) do nothing;
update public.industry_templates t set version = 1
 where version <> 1 and not exists (select 1 from public.industry_template_versions v where v.template_key = t.key and v.version > 1);

-- 改設定＝自動存成新的一版（版本號只往上加，舊版保留）；只改名稱、排序不算新版
create or replace function public.industry_template_versioning()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;     -- 第 1 版在 AFTER INSERT 寫（模板列要先存在）
    return new;
  end if;
  if new.config is distinct from old.config then
    new.version := greatest(old.version, coalesce((select max(version) from public.industry_template_versions where template_key = old.key), 0)) + 1;
    insert into public.industry_template_versions (template_key, version, config, created_by)
    values (new.key, new.version, new.config, auth.uid());
  else
    new.version := old.version;
  end if;
  return new;
end $$;
drop trigger if exists industry_templates_version_ins on public.industry_templates;
create trigger industry_templates_version_ins before insert on public.industry_templates
  for each row execute function public.industry_template_versioning();
drop trigger if exists industry_templates_version_upd on public.industry_templates;
create trigger industry_templates_version_upd before update on public.industry_templates
  for each row execute function public.industry_template_versioning();

create or replace function public.industry_template_first_version()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.industry_template_versions (template_key, version, config, note, created_by)
  values (new.key, new.version, new.config, '第 1 版', auth.uid())
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists industry_templates_version_first on public.industry_templates;
create trigger industry_templates_version_first after insert on public.industry_templates
  for each row execute function public.industry_template_first_version();

-- 兩版差異（升級前預覽）：列出有變動的設定項目
create or replace function public.industry_template_diff(p_key text, p_from int, p_to int)
returns table (item text, before jsonb, after jsonb)
language sql stable security invoker set search_path = public as $$
  with a as (select config from public.industry_template_versions where template_key = p_key and version = p_from),
       b as (select config from public.industry_template_versions where template_key = p_key and version = p_to)
  select coalesce(x.key, y.key), x.value, y.value
    from jsonb_each((select config from a)) x
    full join jsonb_each((select config from b)) y on y.key = x.key
   where x.value is distinct from y.value
   order by 1
$$;
revoke execute on function public.industry_template_diff(text, int, int) from public, anon;
grant execute on function public.industry_template_diff(text, int, int) to authenticated;

-- ---------------------------------------------------------------------
-- 3. 經營規模
-- ---------------------------------------------------------------------
alter table public.tenants add column if not exists business_scale text
  check (business_scale is null or business_scale in ('solo','individual','team'));
comment on column public.tenants.business_scale is '一人工作室（solo）／個人業務（individual）／多人團隊（team）；null＝建立時沒選（既有商家）';

-- ---------------------------------------------------------------------
-- 4. 商家產業：主行業＋兼營
-- ---------------------------------------------------------------------
-- 注意：這張表刻意「不」直接參照 industry_templates，主鍵也用獨立編號。
-- 若 tenants 與 industry_templates 之間多出第二條關聯，資料庫 API 查「商家＋產業名稱」會變成模稜兩可而失敗，
-- 部署前的程式（與總後台）讀商家資料就會出錯。產業代號一樣有檢查：透過模板版本的外鍵，必須是存在的模板與版本。
create table if not exists public.tenant_industries (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  industry_key     text not null,
  kind             text not null default 'primary' check (kind in ('primary','secondary')),
  subcategory      text check (subcategory is null or subcategory ~ '^[a-z][a-z0-9_]{0,29}$'),
  template_version int  not null default 1,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, industry_key),
  foreign key (industry_key, template_version) references public.industry_template_versions(template_key, version)
);
comment on table public.tenant_industries is '商家的主行業與兼營業務；template_version＝這家商家用的模板版本（模板更新不會自動套用）';
create unique index if not exists tenant_industries_one_primary on public.tenant_industries(tenant_id) where kind = 'primary';
drop trigger if exists tenant_industries_touch on public.tenant_industries;
create trigger tenant_industries_touch before update on public.tenant_industries
  for each row execute function public.touch_updated_at();

-- 細類要是該版模板裡有的
create or replace function public.tenant_industries_check()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.subcategory is not null and not exists (
    select 1 from public.industry_template_versions v, jsonb_array_elements(coalesce(v.config->'subcategories', '[]')) s
     where v.template_key = new.industry_key and v.version = new.template_version and s->>'key' = new.subcategory) then
    raise exception '這個產業（第 % 版）沒有「%」這個細類', new.template_version, new.subcategory using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists tenant_industries_check on public.tenant_industries;
create trigger tenant_industries_check before insert or update on public.tenant_industries
  for each row execute function public.tenant_industries_check();

alter table public.tenant_industries enable row level security;
drop policy if exists tenant_industries_read on public.tenant_industries;
create policy tenant_industries_read on public.tenant_industries for select to authenticated
  using (public.is_member(tenant_id) or public.is_platform_admin());
revoke all on public.tenant_industries from anon, authenticated;
grant select on public.tenant_industries to authenticated;   -- 寫入只經下面的平台管理員函式
grant all on public.tenant_industries to service_role;

-- 現有商家：主行業＝原本的產業，固定在第 1 版
insert into public.tenant_industries (tenant_id, industry_key, kind, template_version)
select t.id, t.industry_key, 'primary', 1 from public.tenants t
on conflict (tenant_id, industry_key) do nothing;

-- 新商家（不論從哪裡建立）自動補主行業＝當時最新版；主行業改了也同步
create or replace function public.tenant_primary_industry_sync()
returns trigger language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if tg_op = 'UPDATE' and new.industry_key is not distinct from old.industry_key then return new; end if;
  select version into v from public.industry_templates where key = new.industry_key;
  if tg_op = 'UPDATE' then
    delete from public.tenant_industries where tenant_id = new.id and kind = 'primary' and industry_key <> new.industry_key;
    update public.tenant_industries set kind = 'primary' where tenant_id = new.id and industry_key = new.industry_key;  -- 兼營升主行業：保留原本的版本與細類
  end if;
  insert into public.tenant_industries (tenant_id, industry_key, kind, template_version, created_by)
  values (new.id, new.industry_key, 'primary', coalesce(v, 1), new.created_by)
  on conflict (tenant_id, industry_key) do nothing;
  return new;
end $$;
drop trigger if exists tenants_primary_industry on public.tenants;
create trigger tenants_primary_industry after insert or update of industry_key on public.tenants
  for each row execute function public.tenant_primary_industry_sync();

-- ---------------------------------------------------------------------
-- 5. 平台管理員操作（每一筆都寫操作紀錄）
-- ---------------------------------------------------------------------
create or replace function public._db_audit(p_tenant uuid, p_action text, p_target_type text, p_target_id text, p_summary text, p_before jsonb default null, p_after jsonb default null)
returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs (tenant_id, actor_id, actor_email, action, target_type, target_id, summary, before, after, source)
  values (p_tenant, auth.uid(), (select email from auth.users where id = auth.uid()), p_action, p_target_type, p_target_id, left(p_summary, 500), p_before, p_after, 'db')
$$;
revoke execute on function public._db_audit(uuid, text, text, text, text, jsonb, jsonb) from public, anon, authenticated;
-- 選商家升級到某一版，或退回舊版（D-062：舊商家的資料、自訂設定、已購功能都不動，只換讀哪一版設定）
create or replace function public.set_tenant_template_version(p_tenant uuid, p_industry text, p_version int, p_note text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_from int; v_name text;
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  select template_version into v_from from public.tenant_industries where tenant_id = p_tenant and industry_key = p_industry for update;
  if v_from is null then raise exception '這家商家沒有這個產業' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.industry_template_versions where template_key = p_industry and version = p_version) then
    raise exception '這個產業沒有第 % 版', p_version using errcode = '22023';
  end if;
  if v_from = p_version then return jsonb_build_object('from', v_from, 'to', p_version, 'changed', false); end if;
  update public.tenant_industries set template_version = p_version where tenant_id = p_tenant and industry_key = p_industry;
  select name into v_name from public.industry_templates where key = p_industry;
  perform public._db_audit(p_tenant, 'industry.version', 'tenant_industry', p_industry,
          format('%s 模板由第 %s 版%s第 %s 版%s', v_name, v_from, case when p_version > v_from then '升級到' else '退回' end, p_version,
                 case when coalesce(p_note, '') <> '' then '：' || left(p_note, 100) else '' end),
          jsonb_build_object('version', v_from), jsonb_build_object('version', p_version));
  return jsonb_build_object('from', v_from, 'to', p_version, 'changed', true);
end $$;

-- 加兼營業務，或改主行業／兼營的細類（主行業本身請改 tenants.industry_key）
create or replace function public.upsert_tenant_industry(p_tenant uuid, p_industry text, p_subcategory text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_kind text; v_ver int; v_name text;
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  select version, name into v_ver, v_name from public.industry_templates where key = p_industry;
  if v_ver is null then raise exception '沒有這個產業' using errcode = '22023'; end if;
  select kind into v_kind from public.tenant_industries where tenant_id = p_tenant and industry_key = p_industry;
  if v_kind is null then
    insert into public.tenant_industries (tenant_id, industry_key, kind, subcategory, template_version, created_by)
    values (p_tenant, p_industry, 'secondary', nullif(p_subcategory, ''), v_ver, auth.uid());
  else
    update public.tenant_industries set subcategory = nullif(p_subcategory, '') where tenant_id = p_tenant and industry_key = p_industry;
  end if;
  perform public._db_audit(p_tenant, 'industry.set', 'tenant_industry', p_industry,
          format('%s%s%s', case when v_kind is null then '新增兼營：' else '更新產業細類：' end, v_name,
                 case when coalesce(p_subcategory, '') <> '' then '（' || p_subcategory || '）' else '' end),
          null, jsonb_build_object('industry', p_industry, 'subcategory', nullif(p_subcategory, '')));
end $$;

create or replace function public.remove_tenant_industry(p_tenant uuid, p_industry text)
returns void language plpgsql security definer set search_path = public as $$
declare v_kind text;
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  select kind into v_kind from public.tenant_industries where tenant_id = p_tenant and industry_key = p_industry;
  if v_kind is null then return; end if;
  if v_kind = 'primary' then raise exception '主行業不能移除，請先改主行業' using errcode = '22023'; end if;
  delete from public.tenant_industries where tenant_id = p_tenant and industry_key = p_industry;
  perform public._db_audit(p_tenant, 'industry.remove', 'tenant_industry', p_industry, '移除兼營：' || p_industry);
end $$;

revoke execute on function public.set_tenant_template_version(uuid, text, int, text) from public, anon;
revoke execute on function public.upsert_tenant_industry(uuid, text, text) from public, anon;
revoke execute on function public.remove_tenant_industry(uuid, text) from public, anon;
grant execute on function public.set_tenant_template_version(uuid, text, int, text) to authenticated;
grant execute on function public.upsert_tenant_industry(uuid, text, text) to authenticated;
grant execute on function public.remove_tenant_industry(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- 6. 第 2 版模板內容：細類、經營規模、推薦功能（必要／建議／可選）
--    只加新項目，原本的稱呼、home、mobile_tabs 不動。只有之後新開通、或由平台管理員升級的商家會用到。
--    推薦功能只決定開通精靈預先勾哪些，不會自己開通任何付費功能。
-- ---------------------------------------------------------------------
update public.industry_templates set config = config || '{
  "subcategories": [
    { "key": "nail", "name": "美甲" }, { "key": "lash", "name": "美睫" }, { "key": "hair", "name": "美髮" },
    { "key": "skin", "name": "美容護膚" }, { "key": "brow", "name": "霧眉紋繡" }
  ],
  "scales": ["solo", "team"],
  "modules": { "required": ["booking"], "recommended": ["booking_page", "crm"], "optional": ["catalog", "order", "social", "ai_chat", "line_confirm"] }
}'::jsonb where key = 'beauty' and not (config ? 'modules');

update public.industry_templates set config = config || '{
  "subcategories": [
    { "key": "residential", "name": "住宅設計" }, { "key": "commercial", "name": "商業空間" },
    { "key": "renovation", "name": "老屋翻新" }, { "key": "cabinet", "name": "系統櫃" }
  ],
  "scales": ["individual", "team"],
  "modules": { "required": ["crm"], "recommended": ["order", "quote", "catalog"], "optional": ["social", "ai_chat", "booking", "line_confirm"] }
}'::jsonb where key = 'interior_design' and not (config ? 'modules');

update public.industry_templates set config = config || '{
  "subcategories": [ { "key": "detailing", "name": "汽車美容" }, { "key": "wrap", "name": "包膜改色" }, { "key": "coating", "name": "鍍膜" } ],
  "scales": ["solo", "team"],
  "modules": { "required": ["crm"], "recommended": ["booking", "booking_page", "order"], "optional": ["catalog", "social", "ai_chat"] }
}'::jsonb where key = 'car_detailing' and not (config ? 'modules');

update public.industry_templates set config = config || '{
  "subcategories": [ { "key": "studio", "name": "婚紗工作室" }, { "key": "wedding_day", "name": "婚禮紀錄" } ],
  "scales": ["solo", "team"],
  "modules": { "required": ["crm"], "recommended": ["order", "catalog"], "optional": ["booking", "social", "ai_chat"] }
}'::jsonb where key = 'wedding_photo' and not (config ? 'modules');

update public.industry_templates set config = config || '{
  "subcategories": [ { "key": "agency", "name": "廣告代理" }, { "key": "social_ops", "name": "社群代操" } ],
  "scales": ["individual", "team"],
  "modules": { "required": ["crm"], "recommended": ["order", "catalog", "social"], "optional": ["ai_chat", "quote"] }
}'::jsonb where key = 'marketing_social' and not (config ? 'modules');

update public.industry_templates set config = config || '{
  "scales": ["solo", "individual", "team"],
  "modules": { "required": [], "recommended": ["crm"], "optional": ["catalog", "order", "quote", "booking", "social", "ai_chat"] }
}'::jsonb where key = 'other' and not (config ? 'modules');

update public.industry_template_versions set note = '第 2 版：加上細類、經營規模、推薦功能'
 where version = 2 and note = '';
