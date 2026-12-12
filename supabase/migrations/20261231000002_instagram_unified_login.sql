-- 先套用 20261231000001。統一登入的權杖只屬於該商家選擇的商業資產組合。
-- 保留原表與既有對話。先前只持有 Page token 的測試連線必須重新授權。
alter table public.tenant_integration_secrets
  add column if not exists client_business_id text,
  add column if not exists login_config_id text,
  drop constraint if exists tenant_integration_secrets_token_cipher_check;

-- 由 BOS 伺服器完成登入者權限檢查與 Meta 訂閱後呼叫。
-- 連線與加密憑證同一筆交易寫入，避免新帳號讀到先前的權杖。
create or replace function public.ig_save_unified_connection(
  p_tenant uuid, p_actor uuid, p_account text, p_name text,
  p_business text, p_config text, p_cipher text, p_last4 text,
  p_expires timestamptz, p_data_expires timestamptz, p_scopes text[]
) returns public.tenant_integrations
language plpgsql security invoker set search_path = public, pg_temp as $$
declare saved public.tenant_integrations;
begin
  if nullif(trim(p_business), '') is null or nullif(trim(p_config), '') is null
     or nullif(trim(p_account), '') is null or nullif(p_cipher, '') is null then
    raise exception '缺少統一登入授權資料' using errcode = '22023';
  end if;
  insert into public.tenant_integrations as current_link
    (tenant_id, provider, status, account_id, account_name, scopes, token_last4,
     token_expires_at, data_access_expires_at, connected_by, connected_at, last_refresh_at)
  values
    (p_tenant, 'instagram', 'connected', p_account, left(p_name, 100), p_scopes, p_last4,
     p_expires, p_data_expires, p_actor, now(), now())
  on conflict (tenant_id, provider) do update set
    status = 'connected', account_id = excluded.account_id, account_name = excluded.account_name,
    page_id = null, page_name = '', scopes = excluded.scopes, token_last4 = excluded.token_last4,
    token_expires_at = p_expires, data_access_expires_at = p_data_expires,
    last_error = '', last_error_at = null, connected_by = p_actor, connected_at = now(), last_refresh_at = now(),
    last_event_at = case when current_link.account_id = p_account then current_link.last_event_at end
  where current_link.status = 'disconnected' or current_link.account_id = p_account
  returning * into saved;
  if not found then
    raise exception '請先中斷原有 IG 連結' using errcode = 'P0001';
  end if;
  insert into public.tenant_integration_secrets
    (integration_id, tenant_id, token_cipher, client_business_id, login_config_id)
  values (saved.id, p_tenant, p_cipher, p_business, p_config)
  on conflict (integration_id) do update set
    token_cipher = excluded.token_cipher, client_business_id = excluded.client_business_id,
    login_config_id = excluded.login_config_id, updated_at = now();
  return saved;
end $$;
revoke all on function public.ig_save_unified_connection(uuid, uuid, text, text, text, text, text, text, timestamptz, timestamptz, text[]) from public, anon, authenticated;
grant execute on function public.ig_save_unified_connection(uuid, uuid, text, text, text, text, text, text, timestamptz, timestamptz, text[]) to service_role;
