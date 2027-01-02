-- IG 私訊收回：客人（或商家自己）在 Instagram 收回訊息後，BOS 也把內容刪掉
-- 為什麼：收回後 BOS 還看得到原文，不尊重傳訊人的決定，也不符合 Meta 對收件匣的審查要求。
--   * 內容從「待處理區」「訊息」「對話列表的最後一則」一起清掉，只留「這則訊息已收回」的位置（時間、方向）
--   * 收回通知比原訊息早到、原訊息正在處理、Meta 之後又重送原訊息 → 都不會把內容寫回來（記 7 天訊息編號，不記內容）
--   * 收回的訊息不算「客人在等回覆」

alter table public.inbox_messages add column if not exists deleted_at timestamptz;   -- 傳訊人收回的時間（內容已清空）
create index if not exists inbox_messages_ig_mid on public.inbox_messages(external_id) where platform = 'instagram';

-- 已收回的訊息編號（只有編號，沒有內容；7 天後清掉，比待處理區最長 3 天久）
create table if not exists public.ig_recalled_messages (
  account_id  text not null check (char_length(account_id) between 1 and 100),
  mid         text not null check (char_length(mid) between 1 and 300),
  recalled_at timestamptz not null default now(),
  primary key (account_id, mid)
);
create index if not exists ig_recalled_messages_age on public.ig_recalled_messages(recalled_at);
alter table public.ig_recalled_messages enable row level security;
revoke all on public.ig_recalled_messages from public, anon, authenticated;
grant all on public.ig_recalled_messages to service_role;

-- 重算對話：跟原本一樣，只是最後一則、雙方最後時間不看已收回的；全部都收回時保留時間，方向與預覽清空
create or replace function public.inbox_refresh_thread(p_thread uuid)
returns void language sql security definer set search_path = public as $$
  update public.inbox_threads t set
    last_message_at = s.last_at, last_direction = s.last_dir, last_preview = coalesce(left(s.last_body, 120), ''), last_in_at = s.last_in, last_out_at = s.last_out, message_count = s.n,
    customer_id = coalesce(t.customer_id, (
      select i.customer_id from public.customer_identities i
       where i.tenant_id = t.tenant_id and i.channel = t.platform and lower(i.external_id) = lower(t.contact_external_id) and i.status = 'active'
       limit 1))
  from (
    select coalesce(max(sent_at) filter (where deleted_at is null), max(sent_at)) last_at,
           (array_agg(direction order by sent_at desc, created_at desc) filter (where deleted_at is null))[1] last_dir,
           (array_agg(body order by sent_at desc, created_at desc) filter (where deleted_at is null))[1] last_body,
           max(sent_at) filter (where direction = 'in' and deleted_at is null) last_in,
           max(sent_at) filter (where direction = 'out' and deleted_at is null) last_out,
           count(*)::int n
    from public.inbox_messages where thread_id = p_thread
  ) s
  where t.id = p_thread;
$$;
revoke execute on function public.inbox_refresh_thread(uuid) from anon, public, authenticated;
grant execute on function public.inbox_refresh_thread(uuid) to service_role;

-- 收回一則訊息（伺服器核對過 Meta 簽章後呼叫），回傳清掉內容的訊息數
--   訊息編號（mid）與聯絡人都要相符；IG 轉移過時，原商家存的那一份也一起清掉
create or replace function public.ig_recall_message(p_account text, p_contact text, p_mid text)
returns int language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_threads uuid[]; v_thread uuid;
begin
  if coalesce(p_account, '') = '' or coalesce(p_contact, '') = '' or coalesce(p_mid, '') = '' then return 0; end if;
  -- 跟 ig_ingest_events 排隊：不會剛好在「收回」與「寫入」之間漏掉
  perform pg_advisory_xact_lock(hashtextextended('ig_recall:' || p_account, 0));
  delete from public.ig_recalled_messages where recalled_at < now() - interval '7 days';
  insert into public.ig_recalled_messages (account_id, mid) values (p_account, p_mid) on conflict do nothing;
  delete from public.ig_webhook_queue where account_id = p_account and mid = p_mid;
  with u as (
    update public.inbox_messages m set body = '', deleted_at = now()
      from public.inbox_threads t
     where m.platform = 'instagram' and m.external_id = p_mid and m.deleted_at is null
       and t.tenant_id = m.tenant_id and t.id = m.thread_id and t.contact_external_id = p_contact
    returning m.thread_id)
  select coalesce(array_agg(thread_id), '{}') into v_threads from u;
  foreach v_thread in array v_threads loop perform public.inbox_refresh_thread(v_thread); end loop;
  return cardinality(v_threads);
end $$;
revoke all on function public.ig_recall_message(text, text, text) from public, anon, authenticated;
grant execute on function public.ig_recall_message(text, text, text) to service_role;

-- 寫入私訊：跟 20270106000002 一樣，只多「已收回的不寫」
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

  -- 已經收回的訊息拿掉（跟 ig_recall_message 用同一把鎖）
  perform pg_advisory_xact_lock(hashtextextended('ig_recall:' || v_it.account_id, 0));
  select coalesce(jsonb_agg(e), '[]'::jsonb) into p_events from jsonb_array_elements(p_events) e
   where not exists (select 1 from public.ig_recalled_messages r where r.account_id = v_it.account_id and r.mid = e->>'mid');

  select count(*) into v_old from jsonb_array_elements(p_events) e
   where (e->>'sent_at')::timestamptz < v_it.receiving_since;

  for v_contact, v_name, v_username in
    select e->>'contact', max(coalesce(e->>'name', '')), max(coalesce(e->>'username', ''))
      from jsonb_array_elements(p_events) e
     where (e->>'sent_at')::timestamptz >= v_it.receiving_since and coalesce(e->>'contact', '') <> ''
     group by e->>'contact'
  loop
    -- 私訊只記對話，不建客戶（要成為客戶請在對話頁手動對應）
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
