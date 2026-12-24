-- IG 私訊進來的人不再自動變成客戶
-- 為什麼：私訊只是詢問，還沒簽約、付款；自動建客戶會讓客戶名單混進一堆只問過一句的人。
-- 改成：私訊只記在「粉專訊息」；成交後由店家在對話頁「對應客戶」手動轉成客戶。
-- 已經有登記過這個 IG 帳號的客戶，對話仍會自動對上那位客戶（inbox_refresh_thread 不變）。

-- 1) 關掉自動建客戶（預設也改成關）
alter table public.tenant_integrations alter column auto_create_customers set default false;
update public.tenant_integrations set auto_create_customers = false where auto_create_customers;

-- 2) 寫入私訊時不再建客戶（跟原本一樣，只拿掉 ig_ensure_customer 那段）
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

-- 3) 清掉之前自動建出來、後來沒有任何往來的客戶
--    條件：來源是「IG 私訊」、系統建的（沒有建立人）、沒設銷售階段／負責人、沒填公司電話 Email、沒有報價／案件／預約／待辦／同意紀錄／備註。
--    有任何一項就保留，交給店家自己決定。對話本身不受影響，仍在「粉專訊息」。
--    刪除前先備份到 customers_ig_auto_removed，需要時可以還原。
create table if not exists public.customers_ig_auto_removed (
  removed_at timestamptz not null default now(),
  customer   jsonb not null,
  identities jsonb not null default '[]'::jsonb,
  threads    uuid[] not null default '{}'
);
alter table public.customers_ig_auto_removed enable row level security;
revoke all on public.customers_ig_auto_removed from anon, authenticated, public;
grant all on public.customers_ig_auto_removed to service_role;

do $$
declare c record; v_threads uuid[];
begin
  for c in
    select x.* from public.customers x
     where x.source = 'IG 私訊' and x.created_by is null and x.stage_id is null and x.owner_id is null
       and x.company = '' and x.phone = '' and x.email = '' and (x.note = '' or x.note like 'IG：@%')
       and not exists (select 1 from public.quotes q where q.tenant_id = x.tenant_id and q.customer_id = x.id)
       and not exists (select 1 from public.orders o where o.tenant_id = x.tenant_id and o.customer_id = x.id)
       and not exists (select 1 from public.appointments a where a.tenant_id = x.tenant_id and a.customer_id = x.id)
       and not exists (select 1 from public.follow_up_tasks f where f.tenant_id = x.tenant_id and f.customer_id = x.id)
       and not exists (select 1 from public.contact_consents k where k.tenant_id = x.tenant_id and k.customer_id = x.id)
       and not exists (select 1 from public.customer_events e where e.tenant_id = x.tenant_id and e.customer_id = x.id
                         and e.kind not in ('created', 'identity'))
       and not exists (select 1 from public.customer_identities i where i.tenant_id = x.tenant_id and i.customer_id = x.id
                         and i.channel <> 'instagram')
  loop
    begin
      select coalesce(array_agg(id), '{}') into v_threads from public.inbox_threads where tenant_id = c.tenant_id and customer_id = c.id;
      insert into public.customers_ig_auto_removed (customer, identities, threads)
      values (to_jsonb(c),
              coalesce((select jsonb_agg(to_jsonb(i)) from public.customer_identities i where i.tenant_id = c.tenant_id and i.customer_id = c.id), '[]'::jsonb),
              v_threads);
      update public.inbox_threads set customer_id = null where tenant_id = c.tenant_id and customer_id = c.id;
      delete from public.customers where tenant_id = c.tenant_id and id = c.id;
    exception when foreign_key_violation then
      -- 還有其他資料連著這位客戶（例如付款），保留不動
      null;
    end;
  end loop;
end $$;
