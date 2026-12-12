-- =====================================================================
-- 第二階段 2-1：商品與價格
-- 商品、價格方案（買斷／月費／年費、贈送與試用天數）、組合商品與拆帳金額、
-- 優惠、商品會開通的功能模組（只限我們公司 tenant 0）、合作夥伴與分潤規則。
--
-- 原則（CLAUDE.md）：
--   * 每張表都有 tenant_id 與 RLS；新表明確 GRANT。
--   * 價格、分潤全部是資料，不寫死在程式。
--   * 金額存整數（分）＋幣別。例：39,800 元 = 3980000。
--   * 改價不影響舊訂單：訂單（2-3）會複製成交當下的內容，不回頭讀這些表。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 我們公司（tenant 0）：平台自己也是一家商家（D-004）。最多一家。
-- 只有伺服器／資料庫管理者能設定（登入者沒有這個欄位的修改權限）。
-- ---------------------------------------------------------------------
alter table public.tenants add column if not exists is_platform boolean not null default false;
create unique index if not exists tenants_single_platform on public.tenants (is_platform) where is_platform;
grant select (is_platform) on public.tenants to authenticated;

-- ---------------------------------------------------------------------
-- 新功能模組與權限
-- ---------------------------------------------------------------------
insert into public.modules (key, name, description, depends_on, sort_order) values
  ('catalog', '商品與價格', '商品、價格方案、組合商品、優惠、分潤設定（第二階段）。', '{}', 25)
on conflict (key) do nothing;

insert into public.permissions (key, name, description) values
  ('module.catalog', '使用商品與價格', '查看與維護商品、價格方案、組合商品、優惠'),
  ('revenue.manage', '合作夥伴與分潤設定', '查看與維護合作夥伴、分潤比例（預設只有老闆）')
on conflict (key) do nothing;

insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r join public.permissions p on p.key in ('module.catalog','revenue.manage')
where r.tenant_id is null and r.key = 'owner'
on conflict do nothing;
insert into public.role_permissions (role_id, permission_key)
select r.id, 'module.catalog' from public.roles r where r.tenant_id is null and r.key = 'manager'
on conflict do nothing;

-- ---------------------------------------------------------------------
-- 商品
-- ---------------------------------------------------------------------
create table public.products (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null check (char_length(trim(name)) between 1 and 80),
  description  text not null default '' check (char_length(description) <= 1000),
  kind         text not null default 'single' check (kind in ('single','bundle')),
  -- 購買前要先具備的功能（例：「未成交追蹤」要先有「LINE 串接」）；第 9 階段商城購買前檢查用
  requires_modules text[] not null default '{}',
  status       text not null default 'active' check (status in ('active','archived')),
  sort_order   int  not null default 0,
  created_by   uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id)
);
create index products_tenant on public.products(tenant_id, status, sort_order);
create trigger products_touch before update on public.products
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 價格方案：同一商品可有多個價格（買斷、月繳、年繳）
-- ---------------------------------------------------------------------
create table public.price_plans (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  product_id   uuid not null,
  name         text not null check (char_length(trim(name)) between 1 and 60),
  billing      text not null check (billing in ('one_time','monthly','yearly')),
  amount       bigint not null check (amount >= 0 and amount <= 100000000000),  -- 分
  currency     text not null default 'TWD' check (currency ~ '^[A-Z]{3}$'),
  gift_days    int not null default 0 check (gift_days between 0 and 3650),   -- 買了加送幾天（例：買系統送商家客服首月）
  trial_days   int not null default 0 check (trial_days between 0 and 365),   -- 先試用幾天
  -- 一次付清但有服務期間的方案（例：社群代操兩個月）；null = 沒有期間（買斷、單次交付）
  service_months int check (service_months is null or service_months between 1 and 120),
  is_default   boolean not null default false,
  status       text not null default 'active' check (status in ('active','archived')),
  sort_order   int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade
);
create index price_plans_product on public.price_plans(tenant_id, product_id);
create unique index price_plans_one_default on public.price_plans(product_id) where is_default and status = 'active';
create trigger price_plans_touch before update on public.price_plans
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 組合商品內容＋拆帳金額（例：69,800 ＝ 網站 39,800 ＋ 系統 30,000）
-- 外鍵綁 (tenant_id, product_id)：不可能把別家的商品放進自己的組合
-- ---------------------------------------------------------------------
create table public.bundle_items (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  bundle_id         uuid not null,
  product_id        uuid not null,
  allocated_amount  bigint not null check (allocated_amount >= 0),  -- 分
  sort_order        int not null default 0,
  created_at        timestamptz not null default now(),
  foreign key (tenant_id, bundle_id)  references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete restrict,
  check (bundle_id <> product_id),
  unique (bundle_id, product_id)
);
create index bundle_items_bundle on public.bundle_items(tenant_id, bundle_id);

-- ---------------------------------------------------------------------
-- 優惠：打折（萬分比）、折抵金額、或直接設定優惠價；可限定商品；有期間
-- ---------------------------------------------------------------------
create table public.promotions (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null check (char_length(trim(name)) between 1 and 60),
  kind         text not null check (kind in ('percent','amount','fixed_price')),
  value        bigint not null check (value > 0),   -- percent：萬分比（1000 = 10%）；amount：折抵（分）；fixed_price：優惠價（分）
  product_id   uuid,                                 -- null = 全部商品
  starts_on    date,
  ends_on      date,
  status       text not null default 'active' check (status in ('active','archived')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  check (kind <> 'percent' or value <= 10000),
  check (kind <> 'fixed_price' or product_id is not null),   -- 優惠價一定要指定商品
  check (starts_on is null or ends_on is null or starts_on <= ends_on)
);
create index promotions_tenant on public.promotions(tenant_id, status);
create trigger promotions_touch before update on public.promotions
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------
-- 商品成交後會開通哪些功能模組（只限我們公司 tenant 0 的商品）
-- 開通多久由價格方案決定：買斷＝不到期、月費＝一個月、年費＝一年；加上贈送／試用天數。
-- 實際開通在 2-4（收款確認後新增一筆授權來源）。
-- ---------------------------------------------------------------------
create table public.product_modules (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  product_id  uuid not null,
  module_key  text not null references public.modules(key),
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  unique (product_id, module_key)
);
create index product_modules_product on public.product_modules(tenant_id, product_id);

create or replace function public.is_platform_tenant(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.tenants where id = p_tenant and is_platform)
$$;

-- ---------------------------------------------------------------------
-- 合作夥伴與分潤規則
-- 分潤只做「計算與報表」，不自動撥款（DEVELOPMENT_ROADMAP）。
-- ---------------------------------------------------------------------
create table public.partners (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null check (char_length(trim(name)) between 1 and 60),
  contact      text not null default '' check (char_length(contact) <= 200),
  user_id      uuid references auth.users(id),     -- 2-5 合作夥伴後台登入用
  status       text not null default 'active' check (status in ('active','archived')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id)
);
create index partners_tenant on public.partners(tenant_id, status);
create trigger partners_touch before update on public.partners
  for each row execute function public.touch_updated_at();

create table public.revenue_share_rules (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  product_id      uuid not null,
  partner_id      uuid not null,
  share_type      text not null check (share_type in ('percent','fixed')),
  value           bigint not null check (value > 0),   -- percent：萬分比（5000 = 50%）；fixed：分
  effective_from  date not null default ((now() at time zone 'Asia/Taipei')::date),
  effective_to    date,
  note            text not null default '' check (char_length(note) <= 200),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade,
  foreign key (tenant_id, partner_id) references public.partners(tenant_id, id) on delete restrict,
  check (share_type <> 'percent' or value <= 10000),
  check (effective_to is null or effective_from <= effective_to)
);
create index revenue_share_rules_product on public.revenue_share_rules(tenant_id, product_id);
create trigger revenue_share_rules_touch before update on public.revenue_share_rules
  for each row execute function public.touch_updated_at();

-- =====================================================================
-- RLS
-- 讀：角色可用「商品與價格」且商家授權有效（訂單、報價上線後再放寬給它們）。
-- 寫：同上（伺服器會先檢查一次，資料庫再擋一次）。
-- 合作夥伴與分潤：另外需要「合作夥伴與分潤設定」權限（預設只有老闆）。
-- 商品開通模組：另外限我們公司（tenant 0）。
-- 停用功能不刪資料：沒有任何 delete 權限給登入者，只能「封存」。
-- =====================================================================
alter table public.products            enable row level security;
alter table public.price_plans         enable row level security;
alter table public.bundle_items        enable row level security;
alter table public.promotions          enable row level security;
alter table public.product_modules     enable row level security;
alter table public.partners            enable row level security;
alter table public.revenue_share_rules enable row level security;

create policy products_read  on public.products for select to authenticated
  using (public.can_use_module(tenant_id, 'catalog') or public.is_platform_admin());
create policy products_write on public.products for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog'));
create policy products_update on public.products for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog')) with check (public.can_use_module(tenant_id, 'catalog'));

create policy price_plans_read  on public.price_plans for select to authenticated
  using (public.can_use_module(tenant_id, 'catalog') or public.is_platform_admin());
create policy price_plans_write on public.price_plans for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog'));
create policy price_plans_update on public.price_plans for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog')) with check (public.can_use_module(tenant_id, 'catalog'));

create policy bundle_items_read  on public.bundle_items for select to authenticated
  using (public.can_use_module(tenant_id, 'catalog') or public.is_platform_admin());
create policy bundle_items_write on public.bundle_items for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog'));
create policy bundle_items_update on public.bundle_items for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog')) with check (public.can_use_module(tenant_id, 'catalog'));
-- 組合內容可以移除某一項（只是組合設定，不是業務紀錄；舊訂單有自己的快照）
create policy bundle_items_delete on public.bundle_items for delete to authenticated
  using (public.can_use_module(tenant_id, 'catalog'));

create policy promotions_read  on public.promotions for select to authenticated
  using (public.can_use_module(tenant_id, 'catalog') or public.is_platform_admin());
create policy promotions_write on public.promotions for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog'));
create policy promotions_update on public.promotions for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog')) with check (public.can_use_module(tenant_id, 'catalog'));

create policy product_modules_read on public.product_modules for select to authenticated
  using (public.can_use_module(tenant_id, 'catalog') or public.is_platform_admin());
create policy product_modules_write on public.product_modules for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog') and public.is_platform_tenant(tenant_id));
create policy product_modules_delete on public.product_modules for delete to authenticated
  using (public.can_use_module(tenant_id, 'catalog') and public.is_platform_tenant(tenant_id));

create policy partners_read on public.partners for select to authenticated
  using ((public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage')) or public.is_platform_admin());
create policy partners_write on public.partners for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'));
create policy partners_update on public.partners for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'))
  with check (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'));

create policy share_rules_read on public.revenue_share_rules for select to authenticated
  using ((public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage')) or public.is_platform_admin());
create policy share_rules_write on public.revenue_share_rules for insert to authenticated
  with check (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'));
create policy share_rules_update on public.revenue_share_rules for update to authenticated
  using (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'))
  with check (public.can_use_module(tenant_id, 'catalog') and public.has_permission(tenant_id, 'revenue.manage'));

-- =====================================================================
-- 資料表存取權限（明確 GRANT；Supabase 沒有自動開放新表）
-- tenant_id 不開放修改：資料不能被「搬」到別家商家。
-- =====================================================================
-- 先收回 Supabase 預設給的權限（本機與部分專案會自動開放新表），再只開放需要的
revoke all on public.products, public.price_plans, public.bundle_items, public.promotions,
  public.product_modules, public.partners, public.revenue_share_rules from anon, authenticated;
grant all on public.products, public.price_plans, public.bundle_items, public.promotions,
  public.product_modules, public.partners, public.revenue_share_rules to service_role;

grant select, insert on public.products, public.price_plans, public.bundle_items, public.promotions,
  public.product_modules, public.partners, public.revenue_share_rules to authenticated;
grant delete on public.bundle_items, public.product_modules to authenticated;

grant update (name, description, requires_modules, status, sort_order) on public.products to authenticated;
grant update (name, billing, amount, currency, gift_days, trial_days, service_months, is_default, status, sort_order) on public.price_plans to authenticated;
grant update (allocated_amount, sort_order) on public.bundle_items to authenticated;
grant update (name, kind, value, product_id, starts_on, ends_on, status) on public.promotions to authenticated;
grant update (name, contact, status) on public.partners to authenticated;
grant update (share_type, value, effective_from, effective_to, note) on public.revenue_share_rules to authenticated;

revoke execute on function public.is_platform_tenant(uuid) from anon, public;
grant execute on function public.is_platform_tenant(uuid) to authenticated, service_role;
