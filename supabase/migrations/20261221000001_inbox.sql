-- =====================================================================
-- 粉專收件匣（只讀）：FB、IG 私訊的對話與訊息
-- 搬遷均祐企業 2026-12-12
--
--   * 來源一：均祐企業已存的歷史（一次匯入，source='legacy'），保留原本的訊息編號（mid）
--   * 來源二：Meta 粉專對話（之後持續同步，source='meta'）
--   * 同一個平台的同一則訊息（mid）永遠只記一次：重送、重跑、兩個來源重疊都不會變成兩則
--   * 這一版不能從 BOS 回覆客人（沒有送出按鈕），避免和均祐企業同時發訊息
--   * 寫入只能由伺服器（匯入與同步）；登入者只能讀、綁客戶、改追蹤狀態與備註
-- =====================================================================

create table public.inbox_threads (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  platform            text not null check (platform in ('facebook','instagram')),
  contact_external_id text not null check (char_length(contact_external_id) between 1 and 100),  -- PSID／IGSID
  contact_name        text not null default '' check (char_length(contact_name) <= 200),
  conversation_id     text not null default '' check (char_length(conversation_id) <= 200),
  customer_id         uuid,                                  -- 對應到「客戶」
  stage               text not null default 'open' check (stage in ('open','later','won','lost','stop')),
  -- open 進行中／later 約好改天／won 已成交／lost 已拒絕／stop 不要再聯絡（拒收）
  quoted_at           timestamptz,                           -- 已報價
  handoff_at          timestamptz,                           -- 轉真人處理
  followed_up         boolean not null default false,
  note                text not null default '' check (char_length(note) <= 2000),
  last_message_at     timestamptz,
  last_direction      text check (last_direction in ('in','out')),
  last_preview        text not null default '' check (char_length(last_preview) <= 120),   -- 列表顯示最後一則的開頭
  last_in_at          timestamptz,
  last_out_at         timestamptz,
  message_count       int not null default 0,
  legacy_ref          text not null default '' check (char_length(legacy_ref) <= 100),   -- 均祐企業的聯絡人編號
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (tenant_id, platform, contact_external_id),
  unique (tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id)
);
create index inbox_threads_recent on public.inbox_threads(tenant_id, last_message_at desc);
create trigger inbox_threads_touch before update on public.inbox_threads for each row execute function public.touch_updated_at();

create table public.inbox_messages (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  thread_id   uuid not null,
  platform    text not null check (platform in ('facebook','instagram')),
  external_id text not null check (char_length(external_id) between 1 and 300),   -- Meta 的訊息編號 mid
  direction   text not null check (direction in ('in','out')),                    -- in 客人傳的／out 我們傳的
  body        text not null default '' check (char_length(body) <= 8000),
  sent_at     timestamptz not null,
  by_system   boolean not null default false,                                      -- 系統自動送出（不是本人）
  source      text not null check (source in ('legacy','meta')),
  created_at  timestamptz not null default now(),
  unique (tenant_id, platform, external_id),
  foreign key (tenant_id, thread_id) references public.inbox_threads(tenant_id, id) on delete cascade
);
create index inbox_messages_thread on public.inbox_messages(tenant_id, thread_id, sent_at);
-- 搜尋舊對話：訊息內容與聯絡人名稱
create extension if not exists pg_trgm with schema extensions;
create index inbox_messages_body_trgm on public.inbox_messages using gin (body extensions.gin_trgm_ops);
create index inbox_threads_name_trgm on public.inbox_threads using gin (contact_name extensions.gin_trgm_ops);

create table public.inbox_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  source      text not null check (source in ('legacy','meta')),
  platform    text not null default '' check (platform in ('','facebook','instagram')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  ok          boolean,
  threads     int not null default 0,
  messages_read  int not null default 0,
  messages_added int not null default 0,
  error       text not null default '' check (char_length(error) <= 1000),
  note        text not null default '' check (char_length(note) <= 1000),   -- 成功但要留意的事（例：IG 其他資料夾查不到）
  cutoff      timestamptz          -- 匯入的截止點（舊資料最後一則時間），Meta 同步從這裡接著補
);
create index inbox_sync_runs_recent on public.inbox_sync_runs(tenant_id, source, started_at desc);

-- 新訊息寫入後，重算對話的最後一則、雙方最後時間、則數（亂序到達也正確）；
-- 還沒對應客戶時，如果「客戶 → 聯絡管道」已有同一個帳號，自動對應
create or replace function public.inbox_refresh_thread(p_thread uuid)
returns void language sql security definer set search_path = public as $$
  update public.inbox_threads t set
    last_message_at = s.last_at, last_direction = s.last_dir, last_preview = coalesce(left(s.last_body, 120), ''), last_in_at = s.last_in, last_out_at = s.last_out, message_count = s.n,
    customer_id = coalesce(t.customer_id, (
      select i.customer_id from public.customer_identities i
       where i.tenant_id = t.tenant_id and i.channel = t.platform and lower(i.external_id) = lower(t.contact_external_id) and i.status = 'active'
       limit 1))
  from (
    select max(sent_at) last_at,
           (array_agg(direction order by sent_at desc, created_at desc))[1] last_dir,
           (array_agg(body order by sent_at desc, created_at desc))[1] last_body,
           max(sent_at) filter (where direction = 'in') last_in,
           max(sent_at) filter (where direction = 'out') last_out,
           count(*)::int n
    from public.inbox_messages where thread_id = p_thread
  ) s
  where t.id = p_thread;
$$;

-- 在客戶頁新增 FB／IG 管道帳號時，也把同帳號的粉專對話對應過來（只補還沒對應的）
create or replace function public.trg_identity_links_inbox()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'active' and new.external_id is not null and new.channel in ('facebook','instagram') then
    update public.inbox_threads set customer_id = new.customer_id
     where tenant_id = new.tenant_id and platform = new.channel and lower(contact_external_id) = lower(new.external_id) and customer_id is null;
  end if;
  return new;
end $$;
create trigger customer_identities_link_inbox after insert or update of status, external_id on public.customer_identities
  for each row execute function public.trg_identity_links_inbox();
revoke execute on function public.trg_identity_links_inbox() from anon, public, authenticated;

alter table public.inbox_threads   enable row level security;
alter table public.inbox_messages  enable row level security;
alter table public.inbox_sync_runs enable row level security;

-- 對話內容屬於客戶資料：需要「客戶」功能
create policy inbox_threads_read on public.inbox_threads for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());
create policy inbox_threads_update on public.inbox_threads for update to authenticated
  using (public.can_use_module(tenant_id, 'crm')) with check (public.can_use_module(tenant_id, 'crm'));
-- 私訊內容只有商家自己能看（平台管理員也看不到內容）
create policy inbox_messages_read on public.inbox_messages for select to authenticated
  using (public.can_use_module(tenant_id, 'crm'));
create policy inbox_runs_read on public.inbox_sync_runs for select to authenticated
  using (public.can_use_module(tenant_id, 'crm') or public.is_platform_admin());

revoke all on public.inbox_threads, public.inbox_messages, public.inbox_sync_runs from anon, authenticated;
grant all on public.inbox_threads, public.inbox_messages, public.inbox_sync_runs to service_role;
grant select on public.inbox_threads, public.inbox_messages, public.inbox_sync_runs to authenticated;
grant update (customer_id, stage, followed_up, note) on public.inbox_threads to authenticated;
revoke execute on function public.inbox_refresh_thread(uuid) from anon, public, authenticated;
grant execute on function public.inbox_refresh_thread(uuid) to service_role;
