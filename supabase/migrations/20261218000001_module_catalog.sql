-- =====================================================================
-- 底層補強 A：功能目錄（D-047）
--
-- 平台先「上架」功能，平台管理員才能替個別商家開通：
--   0. 大分類（menu_groups，D-048）：總平台 8 類、商家 9 類；大分類只歸類，子功能（modules）才是授權單位
--   1. modules 加上所屬大分類（group_key）、開發狀態（dev_status）、預計階段（stage_label）
--   2. 只有「測試中（beta）」或「已上架（released）」的功能可以新開給商家（由伺服器檢查）
--   3. 已經開給商家的功能，之後改成停售也不會被關掉（不動任何授權來源，資料也不刪）
--   4. register_module()：新增一個功能＝功能目錄、使用權限、預設角色一次建好
--   5. update_module_info()：在總後台修改名稱、說明、分類、狀態、階段
-- 依賴關係（depends_on）只能在新增時設定，之後不在後台修改，避免影響已開通的商家。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 大分類：新增大分類＝新增一列，不用改選單程式
--   scope = 'tenant'：商家管理後台；'platform'：總平台管理後台
-- ---------------------------------------------------------------------
create table if not exists public.menu_groups (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,29}$'),
  scope       text not null check (scope in ('platform','tenant')),
  name        text not null check (char_length(trim(name)) between 1 and 20),
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now()
);
alter table public.menu_groups enable row level security;
drop policy if exists catalog_read on public.menu_groups;
create policy catalog_read on public.menu_groups for select to authenticated using (true);
revoke all on public.menu_groups from anon, authenticated;
grant select on public.menu_groups to authenticated;
grant all on public.menu_groups to service_role;

insert into public.menu_groups (key, scope, name, sort_order) values
  ('t_home',     'tenant', '營運首頁',     10),
  ('t_customer', 'tenant', '客戶與業務',   20),
  ('t_case',     'tenant', '案件管理',     30),
  ('t_ai',       'tenant', 'AI 智慧服務',  40),
  ('t_social',   'tenant', '社群行銷',     50),
  ('t_finance',  'tenant', '財務管理',     60),
  ('t_booking',  'tenant', '預約與門市',   70),
  ('t_staff',    'tenant', '人員管理',     80),
  ('t_settings', 'tenant', '系統設定',     90),
  ('p_home',     'platform', '營運首頁',   10),
  ('p_tenants',  'platform', '商家管理',   20),
  ('p_sales',    'platform', '業務管理',   30),
  ('p_cases',    'platform', '案件管理',   40),
  ('p_products', 'platform', '產品管理',   50),
  ('p_finance',  'platform', '財務管理',   60),
  ('p_usage',    'platform', '用量管理',   70),
  ('p_settings', 'platform', '系統設定',   80)
on conflict (key) do nothing;

alter table public.modules
  add column if not exists group_key   text not null default 't_settings' references public.menu_groups(key),
  add column if not exists dev_status  text not null default 'planned',
  add column if not exists stage_label text not null default '',
  add column if not exists updated_at  timestamptz not null default now();

alter table public.modules drop constraint if exists modules_dev_status_check;
alter table public.modules add constraint modules_dev_status_check
  check (dev_status in ('planned','developing','beta','released','retired'));
alter table public.modules drop constraint if exists modules_stage_label_check;
alter table public.modules add constraint modules_stage_label_check
  check (char_length(stage_label) <= 20);
alter table public.modules drop constraint if exists modules_name_check;
alter table public.modules add constraint modules_name_check
  check (char_length(trim(name)) between 1 and 40);

drop trigger if exists modules_touch on public.modules;
create trigger modules_touch before update on public.modules
  for each row execute function public.touch_updated_at();

-- 目前的功能歸類（第一階段空殼＝規劃中；第二階段做好的＝已上架）
-- 子功能都屬於商家後台的大分類；「商品與價格」暫放「客戶與業務」
update public.modules set group_key = 't_customer', dev_status = 'released', stage_label = '第二階段' where key in ('crm', 'catalog');
update public.modules set group_key = 't_case',     dev_status = 'released', stage_label = '第二階段' where key = 'order';
update public.modules set group_key = 't_case',     dev_status = 'planned',  stage_label = '第五階段' where key = 'quote';
update public.modules set group_key = 't_booking',  dev_status = 'planned',  stage_label = '第三階段' where key = 'booking';
update public.modules set group_key = 't_booking',  dev_status = 'planned',  stage_label = '第四階段' where key = 'line_confirm';
update public.modules set group_key = 't_social',   dev_status = 'planned',  stage_label = '第七階段' where key = 'social';
update public.modules set group_key = 't_ai',       dev_status = 'planned',  stage_label = '第八階段' where key = 'ai_chat';

-- 說明文字原本寫著「第一階段為空殼選單」，改成給人看的功能說明
update public.modules set description = '客人線上選時段預約' where key = 'booking' and description like '第三階段開發%';
update public.modules set description = '依項目快速試算報價' where key = 'quote' and description like '第五階段開發%';
update public.modules set description = '報價、案件、收款、交付進度' where key = 'order' and description like '第二階段開發%';
update public.modules set description = '在 LINE 一鍵確認客人匯款' where key = 'line_confirm' and description like '第四階段開發%';
update public.modules set description = '社群貼文排程與自動發布' where key = 'social' and description like '第七階段開發%';
update public.modules set description = '用 AI 回覆客人訊息' where key = 'ai_chat' and description like '第八階段開發%';

-- ---------------------------------------------------------------------
-- 新增功能：功能目錄＋使用權限（module.<key>）＋預設角色，一次建好
--   p_roles：哪些系統角色預設可以使用（老闆一定有）
-- ---------------------------------------------------------------------
create or replace function public.register_module(
  p_key text, p_name text, p_description text, p_group text, p_dev_status text,
  p_stage_label text, p_depends_on text[], p_roles text[]
) returns void language plpgsql security definer set search_path = public as $$
declare v_dep text; v_sort int;
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  if p_key is null or p_key !~ '^[a-z][a-z0-9_]{1,29}$' then
    raise exception '功能代號只能用小寫英文、數字和底線，英文開頭，2～30 個字' using errcode = '22023';
  end if;
  if exists (select 1 from public.modules where key = p_key) then
    raise exception '這個功能代號已經存在' using errcode = '23505';
  end if;
  foreach v_dep in array coalesce(p_depends_on, '{}') loop
    if not exists (select 1 from public.modules where key = v_dep) then
      raise exception '依賴的功能不存在：%', v_dep using errcode = '22023';
    end if;
  end loop;
  if not exists (select 1 from public.menu_groups where key = p_group and scope = 'tenant') then
    raise exception '大分類不存在' using errcode = '22023';
  end if;
  select coalesce(max(sort_order), 0) + 10 into v_sort from public.modules;

  insert into public.modules (key, name, description, group_key, dev_status, stage_label, depends_on, sort_order)
  values (p_key, trim(p_name), left(coalesce(p_description, ''), 200), p_group, p_dev_status, coalesce(p_stage_label, ''),
          coalesce(p_depends_on, '{}'), v_sort);
  insert into public.permissions (key, name, description)
  values ('module.' || p_key, '使用' || trim(p_name), '')
  on conflict (key) do nothing;
  insert into public.role_permissions (role_id, permission_key)
  select r.id, 'module.' || p_key from public.roles r
  where r.tenant_id is null and (r.key = 'owner' or r.key = any(coalesce(p_roles, '{}')))
  on conflict do nothing;
end $$;

-- 修改功能資訊（不含代號與依賴關係）。改名時，權限名稱一起更新。
create or replace function public.update_module_info(
  p_key text, p_name text, p_description text, p_group text, p_dev_status text, p_stage_label text
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception '沒有權限' using errcode = '42501'; end if;
  if not exists (select 1 from public.menu_groups where key = p_group and scope = 'tenant') then
    raise exception '大分類不存在' using errcode = '22023';
  end if;
  update public.modules
     set name = trim(p_name), description = left(coalesce(p_description, ''), 200), group_key = p_group,
         dev_status = p_dev_status, stage_label = coalesce(p_stage_label, '')
   where key = p_key;
  if not found then raise exception '功能不存在' using errcode = 'P0002'; end if;
  update public.permissions set name = '使用' || trim(p_name) where key = 'module.' || p_key;
end $$;

revoke execute on function public.register_module(text, text, text, text, text, text, text[], text[]),
  public.update_module_info(text, text, text, text, text, text) from anon, public;
grant execute on function public.register_module(text, text, text, text, text, text, text[], text[]),
  public.update_module_info(text, text, text, text, text, text) to authenticated, service_role;

-- 新欄位：登入者可讀（決定選單、顯示狀態）
grant select on public.modules to authenticated;
