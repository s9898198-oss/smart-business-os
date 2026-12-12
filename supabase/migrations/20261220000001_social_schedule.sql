-- =====================================================================
-- 社群排程（只讀）：從 Post for Me、Buffer 讀回帳號、貼文、逐帳號結果
-- 搬遷均祐企業 2026-12-12
--
--   * 真正的發文由 Post for Me／Buffer 雲端執行；BOS 只讀、只綁回「原本的貼文編號」，
--     絕不在這裡建立或重排貼文（避免重複發文）
--   * 同一篇貼文投多個帳號 → 一篇貼文、多筆「投放結果」；某一個帳號失敗看得見
--   * processed 只代表平台處理完畢，成功或失敗要看逐帳號結果
--   * 平台上找不到的貼文不刪除，標記 missing_since 待查
--   * 寫入只能由伺服器的同步程式（service_role）；登入者只能把帳號綁到案件
-- =====================================================================

create table public.social_accounts (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  provider      text not null check (provider in ('postforme','buffer')),
  external_id   text not null check (char_length(external_id) between 1 and 200),
  platform      text not null default '' check (char_length(platform) <= 40),
  username      text not null default '' check (char_length(username) <= 200),
  status        text not null default '' check (char_length(status) <= 40),
  client_ref    text not null default '' check (char_length(client_ref) <= 200),   -- Post for Me 的 external_id（我們寫上去的客戶代號）
  order_id      uuid,                                                            -- 這個帳號屬於哪一個案件
  first_seen_at timestamptz not null default now(),
  last_synced_at timestamptz,
  missing_since timestamptz,
  unique (tenant_id, provider, external_id),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id)
);

create table public.social_posts (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  provider      text not null check (provider in ('postforme','buffer')),
  external_id   text not null check (char_length(external_id) between 1 and 200),
  caption       text not null default '' check (char_length(caption) <= 4000),
  scheduled_at  timestamptz,
  raw_status    text not null default '' check (char_length(raw_status) <= 40),   -- 平台原始狀態
  status        text not null check (status in ('draft','scheduled','processing','published','partial','failed','unknown')),
  first_seen_at timestamptz not null default now(),
  last_synced_at timestamptz,
  missing_since timestamptz,
  unique (tenant_id, provider, external_id),
  unique (tenant_id, id)
);
create index social_posts_due on public.social_posts(tenant_id, scheduled_at);

-- 一篇貼文 × 一個帳號
create table public.social_post_targets (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null,
  post_id          uuid not null,
  account_id       uuid not null,
  result           text not null default 'pending' check (result in ('pending','success','failed','unknown')),
  platform_post_id text not null default '' check (char_length(platform_post_id) <= 200),
  platform_url     text not null default '' check (char_length(platform_url) <= 1000),
  error            text not null default '' check (char_length(error) <= 1000),
  last_synced_at   timestamptz,
  unique (post_id, account_id),
  foreign key (tenant_id, post_id) references public.social_posts(tenant_id, id) on delete cascade,
  foreign key (tenant_id, account_id) references public.social_accounts(tenant_id, id) on delete cascade
);
create index social_post_targets_account on public.social_post_targets(tenant_id, account_id);

-- 每次同步的紀錄（最新同步時間、成功或錯誤原因）
create table public.social_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  provider    text not null check (provider in ('postforme','buffer')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  accounts    int not null default 0,
  posts       int not null default 0,
  error       text not null default '' check (char_length(error) <= 1000),
  trigger     text not null default 'manual' check (trigger in ('manual','auto','cron'))
);
create index social_sync_runs_recent on public.social_sync_runs(tenant_id, provider, started_at desc);

alter table public.social_accounts     enable row level security;
alter table public.social_posts        enable row level security;
alter table public.social_post_targets enable row level security;
alter table public.social_sync_runs    enable row level security;

create policy social_accounts_read on public.social_accounts for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
create policy social_posts_read on public.social_posts for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
create policy social_targets_read on public.social_post_targets for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
create policy social_runs_read on public.social_sync_runs for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
-- 綁定案件：同商家、可用社群功能、而且案件屬於同一家（外鍵含 tenant_id 保證）
create policy social_accounts_link on public.social_accounts for update to authenticated
  using (public.can_use_module(tenant_id, 'social') and public.has_permission(tenant_id, 'module.social'))
  with check (public.can_use_module(tenant_id, 'social') and public.has_permission(tenant_id, 'module.social'));

revoke all on public.social_accounts, public.social_posts, public.social_post_targets, public.social_sync_runs from anon, authenticated;
grant all on public.social_accounts, public.social_posts, public.social_post_targets, public.social_sync_runs to service_role;
grant select on public.social_accounts, public.social_posts, public.social_post_targets, public.social_sync_runs to authenticated;
grant update (order_id) on public.social_accounts to authenticated;

-- 功能目錄（PR 20）存在時，把社群行銷標成「測試中」，平台管理員才能開給我們公司
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'modules' and column_name = 'dev_status') then
    update public.modules set dev_status = 'beta', stage_label = '搬遷' where key = 'social' and dev_status = 'planned';
  end if;
end $$;
update public.modules set description = '社群貼文排程（讀取 Post for Me、Buffer）'
  where key = 'social' and (description like '第七階段開發%' or description = '社群貼文排程與自動發布');
