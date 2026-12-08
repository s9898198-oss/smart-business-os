-- =====================================================================
-- Smart Business OS — 第一階段：通用底層
-- 商家、成員、角色權限、功能模組授權、邀請、操作紀錄、驗收用測試資料
--
-- 三道防線中的第一道：資料庫 RLS。即使伺服器程式寫錯，也查不到別家資料。
-- 平台管理員與商家老闆必須通過兩步驟驗證（JWT 的 aal = aal2）才有管理權限。
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 共用：updated_at 自動更新
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 產業模板
-- ---------------------------------------------------------------------
create table public.industry_templates (
  key         text primary key,
  name        text not null,
  config      jsonb not null default '{}'::jsonb,
  version     int  not null default 1,
  sort_order  int  not null default 0,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 功能模組目錄（可販售的功能；第一階段都是空殼）
-- ---------------------------------------------------------------------
create table public.modules (
  key          text primary key,
  name         text not null,
  description  text not null default '',
  depends_on   text[] not null default '{}',
  is_metered   boolean not null default false,
  sort_order   int not null default 0,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 權限、角色
-- ---------------------------------------------------------------------
create table public.permissions (
  key         text primary key,
  name        text not null,
  description text not null default ''
);

create table public.roles (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid,                         -- null = 系統預設角色（老闆／店長／員工）
  key         text not null,
  name        text not null,
  rank        int  not null default 0,      -- 數字越大權限越高，用於「不可指派比自己高的角色」
  requires_mfa boolean not null default false,
  is_system   boolean not null default false,
  created_at  timestamptz not null default now()
);
create unique index roles_system_key on public.roles (key) where tenant_id is null;

create table public.role_permissions (
  role_id        uuid not null references public.roles(id) on delete cascade,
  permission_key text not null references public.permissions(key) on delete cascade,
  primary key (role_id, permission_key)
);

-- ---------------------------------------------------------------------
-- 商家
-- ---------------------------------------------------------------------
create table public.tenants (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$'),
  name          text not null check (char_length(name) between 1 and 80),
  industry_key  text not null references public.industry_templates(key),
  status        text not null default 'active' check (status in ('trial','active','suspended','terminated')),
  timezone      text not null default 'Asia/Taipei',
  currency      text not null default 'TWD',
  contact_phone text,
  contact_email text,
  created_by    uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger tenants_touch before update on public.tenants
  for each row execute function public.touch_updated_at();

alter table public.roles
  add constraint roles_tenant_fk foreign key (tenant_id) references public.tenants(id) on delete cascade;

create table public.tenant_branding (
  tenant_id     uuid primary key references public.tenants(id) on delete cascade,
  display_name  text,
  primary_color text not null default '#171717' check (primary_color ~ '^#[0-9a-fA-F]{6}$'),
  logo_path     text,
  updated_at    timestamptz not null default now()
);
create trigger tenant_branding_touch before update on public.tenant_branding
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 使用者基本資料（登入帳號本身由 Supabase Auth 管理）
-- ---------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  full_name   text,
  created_at  timestamptz not null default now()
);

create table public.platform_staff (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  platform_role text not null check (platform_role in ('owner','admin','support')),
  created_at    timestamptz not null default now()
);

create table public.memberships (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  role_id     uuid not null references public.roles(id),
  status      text not null default 'active' check (status in ('active','disabled')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, user_id)
);
create index memberships_user on public.memberships(user_id);
create trigger memberships_touch before update on public.memberships
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 邀請（只存 token 的雜湊值）
-- ---------------------------------------------------------------------
create table public.invitations (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid references public.tenants(id) on delete cascade,  -- null = 平台管理員邀請
  email         text not null,
  role_id       uuid references public.roles(id),
  platform_role text check (platform_role in ('owner','admin','support')),
  token_hash    text not null unique,
  expires_at    timestamptz not null,
  accepted_at   timestamptz,
  accepted_by   uuid references auth.users(id),
  revoked_at    timestamptz,
  invited_by    uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  check ((tenant_id is not null and role_id is not null) or (tenant_id is null and platform_role is not null))
);
create index invitations_tenant on public.invitations(tenant_id);

-- ---------------------------------------------------------------------
-- 功能授權（某家商家開通了什麼、用到何時）
-- ---------------------------------------------------------------------
create table public.tenant_entitlements (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  module_key  text not null references public.modules(key),
  status      text not null default 'active' check (status in ('trial','active','suspended')),
  starts_on   date not null default ((now() at time zone 'Asia/Taipei')::date),
  expires_on  date,          -- null = 無到期日；到期日當天仍可使用，隔天起停用
  note        text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, module_key)
);
create trigger tenant_entitlements_touch before update on public.tenant_entitlements
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 操作紀錄（只能由伺服器寫入；沒有任何人可以修改或刪除）
-- ---------------------------------------------------------------------
create table public.audit_logs (
  id          bigint generated always as identity primary key,
  tenant_id   uuid references public.tenants(id) on delete set null,
  actor_id    uuid,
  actor_email text,
  action      text not null,
  result      text not null default 'success' check (result in ('success','denied','failed')),
  target_type text,
  target_id   text,
  summary     text,
  before      jsonb,
  after       jsonb,
  source      text not null default 'web',
  ip          text,
  created_at  timestamptz not null default now()
);
create index audit_logs_tenant_time on public.audit_logs(tenant_id, created_at desc);
create index audit_logs_time on public.audit_logs(created_at desc);

-- ---------------------------------------------------------------------
-- 驗收用「模組測試資料」：用來證明功能到期／重新開通時資料不會遺失。
-- 不是正式的預約或報價資料。
-- ---------------------------------------------------------------------
create table public.module_test_records (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  module_key  text not null references public.modules(key),
  public_code text not null unique default ('T-' || upper(substr(encode(gen_random_bytes(4), 'hex'), 1, 6))),
  content     text not null check (char_length(content) between 1 and 200),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now()
);
create index module_test_records_tenant on public.module_test_records(tenant_id, module_key);

-- =====================================================================
-- 權限判斷函式（security definer：在函式內查表不受 RLS 遞迴影響）
-- =====================================================================

create or replace function public.current_aal()
returns text language sql stable as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1')
$$;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.platform_staff
    where user_id = auth.uid() and platform_role in ('owner','admin')
  ) and public.current_aal() = 'aal2'
$$;

create or replace function public.is_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.tenant_id = p_tenant and m.user_id = auth.uid()
      and m.status = 'active' and t.status in ('trial','active')
  )
$$;

-- 角色需要兩步驟驗證（例如老闆）但目前登入沒有通過 → 視同沒有權限
create or replace function public.has_permission(p_tenant uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    join public.roles r on r.id = m.role_id
    join public.role_permissions rp on rp.role_id = r.id
    where m.tenant_id = p_tenant and m.user_id = auth.uid()
      and m.status = 'active' and t.status in ('trial','active')
      and rp.permission_key = p_perm
      and (not r.requires_mfa or public.current_aal() = 'aal2')
  )
$$;

create or replace function public.module_active(p_tenant uuid, p_module text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.tenant_entitlements e
    where e.tenant_id = p_tenant and e.module_key = p_module
      and e.status in ('trial','active')
      and e.starts_on <= (now() at time zone 'Asia/Taipei')::date
      and (e.expires_on is null or e.expires_on >= (now() at time zone 'Asia/Taipei')::date)
  )
$$;

-- 使用某個模組 = 成員角色有 module.<key> 權限 ＋ 商家授權有效
create or replace function public.can_use_module(p_tenant uuid, p_module text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_permission(p_tenant, 'module.' || p_module)
     and public.module_active(p_tenant, p_module)
$$;

-- =====================================================================
-- RLS
-- 原則：authenticated 只拿到「讀取」與少數明確允許的寫入；
-- 其他寫入一律經過伺服器（service role）並由伺服器先做權限檢查、寫紀錄。
-- =====================================================================

alter table public.industry_templates  enable row level security;
alter table public.modules             enable row level security;
alter table public.permissions         enable row level security;
alter table public.roles               enable row level security;
alter table public.role_permissions    enable row level security;
alter table public.tenants             enable row level security;
alter table public.tenant_branding     enable row level security;
alter table public.profiles            enable row level security;
alter table public.platform_staff      enable row level security;
alter table public.memberships         enable row level security;
alter table public.invitations         enable row level security;
alter table public.tenant_entitlements enable row level security;
alter table public.audit_logs          enable row level security;
alter table public.module_test_records enable row level security;

-- 目錄資料：登入者可讀
create policy catalog_read on public.industry_templates for select to authenticated using (true);
create policy catalog_read on public.modules            for select to authenticated using (true);
create policy catalog_read on public.permissions        for select to authenticated using (true);
create policy roles_read on public.roles for select to authenticated
  using (tenant_id is null or public.is_member(tenant_id) or public.is_platform_admin());
create policy role_perms_read on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id
                 and (r.tenant_id is null or public.is_member(r.tenant_id) or public.is_platform_admin())));

-- 商家：成員看得到自己的商家；平台管理員看得到全部
create policy tenants_read on public.tenants for select to authenticated
  using (public.is_member(id) or public.is_platform_admin());
create policy tenants_update_settings on public.tenants for update to authenticated
  using (public.has_permission(id, 'settings.manage') or public.is_platform_admin())
  with check (public.has_permission(id, 'settings.manage') or public.is_platform_admin());
create policy tenants_insert_platform on public.tenants for insert to authenticated
  with check (public.is_platform_admin());

create policy branding_read on public.tenant_branding for select to authenticated
  using (public.is_member(tenant_id) or public.is_platform_admin());
create policy branding_update on public.tenant_branding for update to authenticated
  using (public.has_permission(tenant_id, 'settings.manage') or public.is_platform_admin())
  with check (public.has_permission(tenant_id, 'settings.manage') or public.is_platform_admin());

-- 個人資料：自己、同商家可管理員工的人、平台管理員
create policy profiles_read on public.profiles for select to authenticated
  using (
    id = auth.uid()
    or public.is_platform_admin()
    or exists (select 1 from public.memberships m
               where m.user_id = profiles.id and public.has_permission(m.tenant_id, 'staff.manage'))
  );

create policy platform_staff_read on public.platform_staff for select to authenticated
  using (user_id = auth.uid() or public.is_platform_admin());

-- 成員：看得到自己的成員資格；有員工管理權限者看得到同商家全部成員
create policy memberships_read on public.memberships for select to authenticated
  using (user_id = auth.uid() or public.has_permission(tenant_id, 'staff.manage') or public.is_platform_admin());

create policy invitations_read on public.invitations for select to authenticated
  using (
    (tenant_id is not null and public.has_permission(tenant_id, 'staff.manage'))
    or public.is_platform_admin()
  );

-- 功能授權：成員可讀（決定選單）；只有平台管理員可改
create policy entitlements_read on public.tenant_entitlements for select to authenticated
  using (public.is_member(tenant_id) or public.is_platform_admin());
create policy entitlements_write on public.tenant_entitlements for all to authenticated
  using (public.is_platform_admin()) with check (public.is_platform_admin());

-- 操作紀錄：有 audit.read 權限者看自己商家；平台管理員看全部。沒有任何寫入政策。
create policy audit_read on public.audit_logs for select to authenticated
  using ((tenant_id is not null and public.has_permission(tenant_id, 'audit.read')) or public.is_platform_admin());

-- 模組測試資料：必須「角色可用該模組」且「商家授權有效」才讀寫得到；
-- 平台管理員只能讀（用來確認到期期間資料仍保留）。
create policy test_records_read on public.module_test_records for select to authenticated
  using (public.can_use_module(tenant_id, module_key) or public.is_platform_admin());
create policy test_records_insert on public.module_test_records for insert to authenticated
  with check (public.can_use_module(tenant_id, module_key) and created_by = auth.uid());

-- =====================================================================
-- 資料表存取權限（明確列出，不依賴 Supabase「自動開放新資料表」設定）
-- 先全部收回，再只開放需要的；實際能看到哪幾列仍由上面的 RLS 決定。
-- =====================================================================
revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from anon;

-- 伺服器（service_role）：完整權限，只在伺服器端、權限檢查後使用
grant usage on schema public to service_role, authenticated;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- 登入者：只能讀（RLS 再過濾成自己商家的資料）
grant select on all tables in schema public to authenticated;
-- 少數允許的寫入
grant insert on public.tenants to authenticated;                                   -- 只有平台管理員（RLS）
grant insert, update, delete on public.tenant_entitlements to authenticated;       -- 只有平台管理員（RLS）
grant insert on public.module_test_records to authenticated;                       -- 角色可用且授權有效（RLS）
-- 欄位層級：一般登入者只能改商家的少數欄位（防止老闆自己改狀態或代號）
grant update (name, contact_phone, contact_email) on public.tenants to authenticated;
grant update (display_name, primary_color, logo_path) on public.tenant_branding to authenticated;
-- 權限判斷函式
grant execute on function public.current_aal(), public.is_platform_admin(), public.is_member(uuid),
  public.has_permission(uuid, text), public.module_active(uuid, text), public.can_use_module(uuid, text)
  to authenticated;

-- =====================================================================
-- 新使用者 → 自動建立 profile
-- =====================================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', null))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =====================================================================
-- 目錄資料（設定，不寫死在程式）
-- =====================================================================
insert into public.industry_templates (key, name, sort_order, config) values
  ('car_detailing',    '汽車美容・包膜',   10, '{"resource_label":"車位","customer_label":"車主"}'),
  ('wedding_photo',    '婚紗・婚禮攝影',   20, '{"resource_label":"攝影師","customer_label":"新人"}'),
  ('interior_design',  '室內設計',         30, '{"resource_label":"設計師","customer_label":"屋主"}');

insert into public.modules (key, name, description, depends_on, sort_order) values
  ('booking',      '線上預約',      '第三階段開發。第一階段為空殼選單。', '{}', 10),
  ('quote',        '報價試算',      '第五階段開發。第一階段為空殼選單。', '{}', 20),
  ('order',        '訂單',          '第二階段開發。第一階段為空殼選單。', '{}', 30),
  ('line_confirm', 'LINE 確認收款', '第四階段開發。需要先開通線上預約。', '{booking}', 40),
  ('social',       '社群行銷',      '第七階段開發。第一階段為空殼選單。', '{}', 50),
  ('ai_chat',      'AI 智慧客服',   '第八階段開發。第一階段為空殼選單。', '{}', 60);

insert into public.permissions (key, name) values
  ('settings.manage',     '商家設定管理'),
  ('staff.manage',        '員工與權限管理'),
  ('audit.read',          '查看操作紀錄'),
  ('module.booking',      '使用線上預約'),
  ('module.quote',        '使用報價試算'),
  ('module.order',        '使用訂單'),
  ('module.line_confirm', '使用 LINE 確認收款'),
  ('module.social',       '使用社群行銷'),
  ('module.ai_chat',      '使用 AI 智慧客服');

insert into public.roles (tenant_id, key, name, rank, requires_mfa, is_system) values
  (null, 'owner',   '老闆', 100, true,  true),
  (null, 'manager', '店長',  50, false, true),
  (null, 'staff',   '員工',  10, false, true);

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join public.permissions p
where r.tenant_id is null and r.key = 'owner';

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join public.permissions p
where r.tenant_id is null and r.key = 'manager'
  and p.key in ('audit.read','module.booking','module.quote','module.order','module.line_confirm','module.social','module.ai_chat');

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join public.permissions p
where r.tenant_id is null and r.key = 'staff'
  and p.key in ('module.booking','module.quote','module.order');

-- =====================================================================
-- 商家標誌（公開圖片，由伺服器上傳）
-- =====================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenant-logos', 'tenant-logos', true, 524288, array['image/png','image/jpeg','image/webp','image/svg+xml'])
on conflict (id) do nothing;

-- =====================================================================
-- 目前登入者在某商家的權限與已開通功能（選單與伺服器檢查共用同一個判斷）
-- =====================================================================
create or replace function public.my_tenant_access(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'is_member', public.is_member(p_tenant),
    'permissions', coalesce((
      select jsonb_agg(p.key order by p.key) from public.permissions p
      where public.has_permission(p_tenant, p.key)), '[]'::jsonb),
    'active_modules', coalesce((
      select jsonb_agg(m.key order by m.sort_order) from public.modules m
      where public.is_member(p_tenant) and public.module_active(p_tenant, m.key)), '[]'::jsonb)
  )
$$;
revoke execute on function public.my_tenant_access(uuid) from anon, public;
grant execute on function public.my_tenant_access(uuid) to authenticated, service_role;
