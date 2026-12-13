-- =====================================================================
-- IG 私訊：上線前資料隔離加固。要先執行過 31、32。可以重複執行。
--
--   1. receiving_since：這家商家「從什麼時候開始」接收這個 IG 的私訊。
--      第一次連結、換帳號、中斷或失效後重新連結 → 重設成現在；同一個 IG 在已連結狀態下重新授權 → 保留。
--      IG 轉給新商家後，原始發送時間早於這個時間的私訊（原商家的延遲或重送）一律不收、也不建客戶。
--   2. ig_webhook_queue：Meta 送來的私訊先放進待處理區，馬上回 200 給 Meta（不會因為我們暫時連不到 Meta 被停用通知），
--      確認授權後才寫進商家。暫時失敗就照時間表重試；處理完立刻刪除。只有伺服器讀得到。
--   3. ig_ingest_events：寫入商家前鎖住那一筆連線，確認還是同一次連結（狀態、連結時間都沒變）才寫，
--      所以「確認授權」和「實際寫入」之間發生轉移時，這批會被擋下，不會寫進原商家。
-- =====================================================================

alter table public.tenant_integrations add column if not exists receiving_since timestamptz;
update public.tenant_integrations set receiving_since = coalesce(connected_at, now()) where receiving_since is null;

-- 連線＋權杖同一筆交易寫入（32 的版本加上 receiving_since）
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
     token_expires_at, data_access_expires_at, connected_by, connected_at, last_refresh_at, receiving_since)
  values
    (p_tenant, 'instagram', 'connected', p_account, left(p_name, 100), p_scopes, p_last4,
     p_expires, p_data_expires, p_actor, now(), now(), now())
  on conflict (tenant_id, provider) do update set
    status = 'connected', account_id = excluded.account_id, account_name = excluded.account_name,
    page_id = null, page_name = '', scopes = excluded.scopes, token_last4 = excluded.token_last4,
    token_expires_at = p_expires, data_access_expires_at = p_data_expires,
    last_error = '', last_error_at = null, connected_by = p_actor, connected_at = now(), last_refresh_at = now(),
    last_event_at = case when current_link.account_id = p_account then current_link.last_event_at end,
    -- 只有「同一個 IG、一直是已連結」的重新授權才保留接收起點；其他情況（中斷、失效、換帳號）從現在開始
    receiving_since = case when current_link.status = 'connected' and current_link.account_id = p_account
                           then coalesce(current_link.receiving_since, current_link.connected_at, now()) else now() end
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

-- ---------------------------------------------------------------------
-- 待處理區：一則私訊一列（同一個 IG 帳號的同一則 mid 只放一次）
-- ---------------------------------------------------------------------
create table if not exists public.ig_webhook_queue (
  id              bigserial primary key,
  account_id      text not null check (char_length(account_id) between 1 and 100),
  mid             text not null check (char_length(mid) between 1 and 300),
  contact_id      text not null check (char_length(contact_id) between 1 and 100),
  direction       text not null check (direction in ('in','out')),
  body            text not null default '' check (char_length(body) <= 8000),
  sent_at         timestamptz not null,
  received_at     timestamptz not null default now(),
  attempts        int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error      text not null default '' check (char_length(last_error) <= 300),
  unique (account_id, mid)
);
create index if not exists ig_webhook_queue_due on public.ig_webhook_queue(next_attempt_at, id);
alter table public.ig_webhook_queue enable row level security;
revoke all on public.ig_webhook_queue from anon, authenticated;
grant all on public.ig_webhook_queue to service_role;
grant usage, select on sequence public.ig_webhook_queue_id_seq to service_role;

-- 取出到期的待處理私訊（同時有兩個處理程序也不會拿到同一列；處理中斷的 2 分鐘後可以再被拿）
create or replace function public.ig_queue_claim(p_limit int, p_accounts text[] default null)
returns setof public.ig_webhook_queue language sql security invoker set search_path = public, pg_temp as $$
  update public.ig_webhook_queue q
     set next_attempt_at = now() + interval '2 minutes', attempts = q.attempts + 1
   where q.id in (
     select id from public.ig_webhook_queue
      where next_attempt_at <= now() and (p_accounts is null or account_id = any(p_accounts))
      order by id limit greatest(1, least(p_limit, 500))
      for update skip locked)
  returning q.*;
$$;
revoke all on function public.ig_queue_claim(int, text[]) from public, anon, authenticated;
grant execute on function public.ig_queue_claim(int, text[]) to service_role;

-- ---------------------------------------------------------------------
-- 寫入商家（伺服器確認過 Meta 授權後呼叫）
--   p_events：[{ "contact": "...", "mid": "...", "direction": "in|out", "body": "...", "sent_at": "...", "name": "...", "username": "..." }]
--   回傳 { "stale": true }（連線已變，什麼都沒寫）或 { "added": n, "too_old": n }
-- ---------------------------------------------------------------------
create or replace function public.ig_ingest_events(p_integration uuid, p_tenant uuid, p_connected_at timestamptz, p_events jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_it public.tenant_integrations;
  v_contact text; v_name text; v_username text; v_thread uuid;
  v_added int := 0; v_n int; v_old int;
begin
  -- 鎖住這一筆連線：中斷／轉移要改它時會等這批寫完（同一個 IG 的寫入也一批一批來）；已經改過就不寫
  select * into v_it from public.tenant_integrations
   where id = p_integration and tenant_id = p_tenant and provider = 'instagram' for no key update;
  if not found or v_it.status <> 'connected' or v_it.connected_at is distinct from p_connected_at then
    return jsonb_build_object('stale', true);
  end if;

  select count(*) into v_old from jsonb_array_elements(p_events) e
   where (e->>'sent_at')::timestamptz < v_it.receiving_since;

  for v_contact, v_name, v_username in
    select e->>'contact', max(coalesce(e->>'name', '')), max(coalesce(e->>'username', ''))
      from jsonb_array_elements(p_events) e
     where (e->>'sent_at')::timestamptz >= v_it.receiving_since and coalesce(e->>'contact', '') <> ''
     group by e->>'contact'
  loop
    -- 新的人傳私訊才建客戶（只看接收起點之後的訊息）
    if v_it.auto_create_customers and exists (
         select 1 from jsonb_array_elements(p_events) e
          where e->>'contact' = v_contact and e->>'direction' = 'in' and (e->>'sent_at')::timestamptz >= v_it.receiving_since) then
      perform public.ig_ensure_customer(p_tenant, v_contact, v_name, v_username);
    end if;
    insert into public.inbox_threads as t (tenant_id, platform, contact_external_id, contact_name)
    values (p_tenant, 'instagram', left(v_contact, 100),
            left(coalesce(nullif(v_name, ''), nullif('@' || v_username, '@'), ''), 200))
    on conflict (tenant_id, platform, contact_external_id) do update
      set contact_name = case when t.contact_name = '' then excluded.contact_name else t.contact_name end
    returning t.id into v_thread;
    insert into public.inbox_messages (tenant_id, thread_id, platform, external_id, direction, body, sent_at, by_system, source)
    select p_tenant, v_thread, 'instagram', left(e->>'mid', 300), case when e->>'direction' = 'out' then 'out' else 'in' end,
           left(coalesce(e->>'body', ''), 8000), (e->>'sent_at')::timestamptz, false, 'meta'
      from jsonb_array_elements(p_events) e
     where e->>'contact' = v_contact and coalesce(e->>'mid', '') <> '' and (e->>'sent_at')::timestamptz >= v_it.receiving_since
    on conflict (tenant_id, platform, external_id) do nothing;
    get diagnostics v_n = row_count;
    v_added := v_added + v_n;
    if v_n > 0 then perform public.inbox_refresh_thread(v_thread); end if;
  end loop;

  update public.tenant_integrations set last_event_at = now() where id = p_integration;
  return jsonb_build_object('added', v_added, 'too_old', v_old);
end $$;
revoke all on function public.ig_ingest_events(uuid, uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.ig_ingest_events(uuid, uuid, timestamptz, jsonb) to service_role;
