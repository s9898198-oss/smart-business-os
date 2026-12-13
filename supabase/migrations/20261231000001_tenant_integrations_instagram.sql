-- =====================================================================
-- 第三方平台串接管理（D-049 共用底層）＋ 第一個接上：商家自己的 Instagram 私訊
-- 2026-12-12 業主要求：每家商家用 Meta 官方授權頁（Facebook 登入商家版，config_id）連結自己的粉專＋IG，BOS 收私訊、
-- 建立客戶、記錄對話、追蹤未回覆；各商家資料完全隔離。
--
--   * tenant_integrations：每家商家、每個服務一列（狀態、帳號、到期日、最後收到、異常原因）
--     → 商家「串接管理」頁、總後台「串接狀態」都讀這張；**沒有權杖欄位**
--   * tenant_integration_secrets：權杖（伺服器加密後才存，AES-256-GCM，金鑰在 Vercel 環境變數）
--     → 只有伺服器（service_role）讀得到；登入者、平台管理員都讀不到
--   * 同一個 IG 帳號同時只能接在一家商家：Webhook 收到的訊息只會進那一家
--   * 對話、訊息沿用「粉專訊息」的 inbox_threads／inbox_messages（同一則 mid 只記一次）
--   * 這一版只收不發：BOS 不會替商家回覆或主動傳訊息給客人
-- =====================================================================

insert into public.permissions (key, name, description) values
  ('integrations.manage', '串接管理', '連結、重新授權、中斷商家自己的 IG、FB、LINE 等第三方帳號（預設只有老闆）')
on conflict (key) do nothing;
insert into public.role_permissions (role_id, permission_key)
select r.id, 'integrations.manage' from public.roles r where r.tenant_id is null and r.key = 'owner'
on conflict do nothing;

create table public.tenant_integrations (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references public.tenants(id) on delete cascade,
  provider                text not null check (provider in ('instagram')),   -- 之後加 line、facebook…
  status                  text not null default 'connected' check (status in ('connected','expired','error','disconnected')),
  account_id              text check (account_id is null or char_length(account_id) between 1 and 100),   -- IG 專業帳號編號（Webhook 的 entry.id）
  account_name            text not null default '' check (char_length(account_name) <= 100),               -- @帳號
  page_id                 text check (page_id is null or char_length(page_id) between 1 and 100),          -- IG 連著的 FB 粉專（訂閱通知用）
  page_name               text not null default '' check (char_length(page_name) <= 200),
  scopes                  text[] not null default '{}',
  token_last4             text not null default '' check (char_length(token_last4) <= 4),                  -- 畫面只顯示末 4 碼
  token_expires_at        timestamptz,            -- 權杖到期（粉專權杖通常不會過期＝空白；系統每天檢查是否仍有效）
  data_access_expires_at  timestamptz,            -- 資料存取權限到期（和權杖到期分開記，D-049）
  auto_create_customers   boolean not null default true,   -- 新的人傳私訊就自動建立客戶
  last_event_at           timestamptz,            -- 最後一次收到 Meta 通知
  last_refresh_at         timestamptz,            -- 最後一次每日檢查成功
  last_error              text not null default '' check (char_length(last_error) <= 500),
  last_error_at           timestamptz,
  connected_by            uuid references auth.users(id),
  connected_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  unique (tenant_id, provider)
);
-- 同一個 IG 帳號同時只能屬於一家（中斷後可以給別家接）
create unique index tenant_integrations_account on public.tenant_integrations(provider, account_id)
  where account_id is not null and status <> 'disconnected';
create trigger tenant_integrations_touch before update on public.tenant_integrations for each row execute function public.touch_updated_at();

create table public.tenant_integration_secrets (
  integration_id  uuid primary key references public.tenant_integrations(id) on delete cascade,
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  token_cipher    text not null check (char_length(token_cipher) <= 4000),   -- v1:iv:tag:密文（base64）
  updated_at      timestamptz not null default now()
);

alter table public.tenant_integrations        enable row level security;
alter table public.tenant_integration_secrets enable row level security;

-- 狀態：有「串接管理」權限的人、平台管理員（總後台串接狀態）看得到；寫入一律經過伺服器
create policy tenant_integrations_read on public.tenant_integrations for select to authenticated
  using (public.has_permission(tenant_id, 'integrations.manage') or public.is_platform_admin());
-- 權杖：沒有任何 policy、也不給 authenticated 權限 → 只有伺服器讀得到

revoke all on public.tenant_integrations, public.tenant_integration_secrets from anon, authenticated;
grant all on public.tenant_integrations, public.tenant_integration_secrets to service_role;
grant select on public.tenant_integrations to authenticated;

-- ---------------------------------------------------------------------
-- 私訊來的人 → 客戶（伺服器專用）
-- 同一家商家、同一個 IG 使用者只會有一位客戶：兩則通知同時到也不會建出兩位（交易鎖）。
-- 已經在客戶頁登記過這個 IG 編號 → 直接用那位；否則新增客戶＋管道帳號。
-- ---------------------------------------------------------------------
create or replace function public.ig_ensure_customer(p_tenant uuid, p_igsid text, p_name text, p_username text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_customer uuid; v_name text;
begin
  if p_igsid is null or char_length(trim(p_igsid)) = 0 then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':instagram:' || lower(p_igsid), 0));
  select i.customer_id into v_customer from public.customer_identities i
   where i.tenant_id = p_tenant and i.channel = 'instagram' and lower(i.external_id) = lower(p_igsid) and i.status = 'active'
   limit 1;
  if v_customer is not null then return v_customer; end if;
  v_name := left(coalesce(nullif(trim(p_name), ''), nullif('@' || trim(p_username), '@'), 'IG 客人 ' || right(p_igsid, 4)), 80);
  insert into public.customers (tenant_id, name, source, note)
  values (p_tenant, v_name, 'IG 私訊', case when coalesce(trim(p_username), '') <> '' then 'IG：@' || left(trim(p_username), 60) else '' end)
  returning id into v_customer;
  insert into public.customer_identities (tenant_id, customer_id, channel, external_id, display_name)
  values (p_tenant, v_customer, 'instagram', left(p_igsid, 200), left(coalesce(nullif(trim(p_username), ''), v_name), 80));
  return v_customer;
end $$;
revoke execute on function public.ig_ensure_customer(uuid, text, text, text) from anon, public, authenticated;
grant execute on function public.ig_ensure_customer(uuid, text, text, text) to service_role;
