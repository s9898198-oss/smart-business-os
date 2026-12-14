-- =====================================================================
-- F2 選單、手機分頁、角色首頁改讀產業設定檔＋個人偏好＋功能改名
--
-- 相容性：全部是加法或只改顯示名稱，舊程式照常運作（F2 程式還沒上線前先跑這支也沒問題）。
--   1. 設定檔格式檢查多認得三個項目：nav_first（選單順序）、home_cards（各角色首頁卡片）、apply_labels（共用頁面稱呼）。
--      已存的模板與版本一個字都不改；美業第 1、2 版沒有這三項，畫面由程式內建的美業預設值決定，跟現在一模一樣。
--   2. 個人偏好資料表 user_preferences：首頁「全店／我的工作」、預約總表「人員分欄／當日清單」記在帳號上（換裝置也在）。
--      只能讀寫自己的；只收列出來的項目與值。不碰任何權限（D-058：既有商家的權限不自動變更）。
--   3. 對外名稱（D-060）：商家客服 → 智慧接待；後台大分類 AI 智慧服務 → 智慧經營。功能代號 ai_chat 不變，已開通的商家不受影響。
-- 還原：程式切回 F1 版即可；這支加的東西留著不影響舊程式（見部署檔「39_停用（只在必要時）」）。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 設定檔格式檢查（跟 src/lib/industry/config.ts 一起改）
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
    when 'nav_first' then   -- F2：排在選單最前面的功能
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not between 1 and 5 then
        errs := array_append(errs, 'nav_first 要是 1～5 個功能代號');
      else
        seen := '{}';
        for e in select * from jsonb_array_elements(v) loop
          if jsonb_typeof(e) <> 'string' or not exists (select 1 from public.modules m where m.key = e #>> '{}') then
            errs := array_append(errs, format('nav_first 有不存在的功能：%s', e::text));
          elsif (e #>> '{}') = any(seen) then
            errs := array_append(errs, format('nav_first 重複：%s', e #>> '{}'));
          else
            seen := array_append(seen, (e #>> '{}'));
          end if;
        end loop;
      end if;
    when 'home_cards' then   -- F2：各角色首頁的卡片與順序
      if jsonb_typeof(v) <> 'object' or (v - array['owner','manager','staff','solo']) <> '{}'::jsonb then
        errs := array_append(errs, 'home_cards 只能有 owner、manager、staff、solo 四種畫面');
      else
        for l, e in select * from jsonb_each(v) loop
          if jsonb_typeof(e) <> 'array' or jsonb_array_length(e) not between 1 and 8
             or exists (select 1 from jsonb_array_elements(e) x where jsonb_typeof(x) <> 'string'
                          or (x #>> '{}') not in ('quick','next','today_list','todo','stats','owner_kpi','sources','share_link'))
             or (select count(distinct x) from jsonb_array_elements(e) x) <> jsonb_array_length(e) then
            errs := array_append(errs, format('home_cards.%s 要是 1～8 張不重複的卡片（quick、next、today_list、todo、stats、owner_kpi、sources、share_link）', l));
          end if;
        end loop;
      end if;
    when 'apply_labels' then   -- F2：共用頁面要不要用產業稱呼
      if jsonb_typeof(v) <> 'boolean' then errs := array_append(errs, 'apply_labels 要是 true 或 false'); end if;
    else
      errs := array_append(errs, format('不認得的設定項目：%s', k));
    end case;
  end loop;
  if (p ? 'nav_first' or p ? 'home_cards') and not p ? 'home' then
    errs := array_append(errs, '選單順序、首頁卡片要搭配首頁類型（home）一起設定');
  end if;
  return errs;
end $$;

-- ---------------------------------------------------------------------
-- 2. 個人偏好（每人、每家商家、每個項目一列）
-- ---------------------------------------------------------------------
create table if not exists public.user_preferences (
  user_id    uuid not null references auth.users(id) on delete cascade,
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, tenant_id, key),
  constraint user_preferences_known check (
    (key = 'home_view'    and value in ('"shop"'::jsonb, '"mine"'::jsonb)) or
    (key = 'booking_view' and value in ('"cols"'::jsonb, '"list"'::jsonb))
  )
);
comment on table public.user_preferences is '個人畫面偏好（首頁全店／我的工作、預約總表檢視）。只影響自己的畫面，不影響資料與權限';
alter table public.user_preferences enable row level security;
drop policy if exists user_preferences_own on public.user_preferences;
create policy user_preferences_own on public.user_preferences for all to authenticated
  using (user_id = auth.uid() and public.is_member(tenant_id))
  with check (user_id = auth.uid() and public.is_member(tenant_id));
revoke all on public.user_preferences from anon, authenticated;
grant select, insert, update, delete on public.user_preferences to authenticated;
grant all on public.user_preferences to service_role;

-- ---------------------------------------------------------------------
-- 3. 對外名稱（D-060，業主 12/14）：只改顯示名稱
-- ---------------------------------------------------------------------
update public.modules     set name = '智慧接待'     where key = 'ai_chat' and name = '商家客服';
update public.modules     set description = '即時回覆客人的詢問' where key = 'ai_chat' and description = '用 AI 回覆客人訊息';
update public.permissions set name = '使用智慧接待' where key = 'module.ai_chat' and name = '使用商家客服';
update public.menu_groups set name = '智慧經營'     where key = 't_ai' and name = 'AI 智慧服務';
