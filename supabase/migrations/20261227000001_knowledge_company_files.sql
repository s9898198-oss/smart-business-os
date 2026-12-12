-- 企業知識庫：分類、哪個企業的知識、附件檔案（業主 2026-12-13：「企業知識庫無法放檔案，也要分類，這是誰的企業知識」）
-- 平台層（D-024、D-032）：沒有 tenant_id，商家身分一律讀不到；附件只有讀得到那條知識的人才拿得到下載連結。

alter table public.platform_knowledge_items
  add column if not exists company  text not null default '' check (char_length(company) <= 80),   -- 這是哪個企業的知識（我們自己或某個客戶）
  add column if not exists category text not null default '' check (char_length(category) <= 40);  -- 分類（定價、話術、流程…）
create index if not exists platform_knowledge_company on public.platform_knowledge_items(company, category);

-- 從均祐企業搬過來的：企業填「均祐企業」，分類從原本的標籤挑一個最具代表性的（之後可以自己改）。不算改內容、不加版本、不動更新時間
alter table public.platform_knowledge_items disable trigger platform_knowledge_touch;
update public.platform_knowledge_items set company = '均祐企業' where legacy_ref <> '' and company = '';
update public.platform_knowledge_items k set category = c.x
from (
  select i.id, (select x from unnest(array['定價','話術','銷售策略','產業策略','客服','交付','合約','內容規則','廣告','客戶追蹤','消費心理','風險','決策','企業資訊','商業秘訣','新事業']) with ordinality t(x, n)
                where x = any(i.tags) order by n limit 1) as x
  from public.platform_knowledge_items i where i.category = ''
) c
where k.id = c.id and c.x is not null and k.legacy_ref <> '';
alter table public.platform_knowledge_items enable trigger platform_knowledge_touch;

grant insert (company, category) on public.platform_knowledge_items to authenticated;
grant update (company, category) on public.platform_knowledge_items to authenticated;

-- 修改時一起存企業與分類（以使用者身分執行，RLS 照樣檢查）
drop function if exists public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text);
create or replace function public.update_platform_knowledge(p_id uuid, p_title text, p_content text, p_applies_when text, p_rationale text, p_outcome text,
  p_tags text[], p_origin text, p_verification text, p_owner_only boolean, p_reason text, p_company text, p_category text)
returns int language plpgsql security invoker set search_path = public as $$
declare v int;
begin
  perform set_config('bos.change_reason', left(coalesce(p_reason, ''), 300), true);
  update public.platform_knowledge_items set title = trim(p_title), content = trim(p_content), applies_when = coalesce(p_applies_when, ''),
    rationale = coalesce(p_rationale, ''), outcome = coalesce(p_outcome, ''), tags = coalesce(p_tags, '{}'), origin = p_origin,
    verification = p_verification, owner_only = coalesce(p_owner_only, false), company = left(trim(coalesce(p_company, '')), 80),
    category = left(trim(coalesce(p_category, '')), 40), updated_by = auth.uid()
  where id = p_id
  returning version into v;
  if v is null then raise exception '找不到這條知識，或沒有權限修改' using errcode = '42501'; end if;
  return v;
end $$;
revoke execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text, text, text) from anon, public;
grant execute on function public.update_platform_knowledge(uuid, text, text, text, text, text, text[], text, text, boolean, text, text, text) to authenticated;

-- 附件：一條知識可以放多個檔案。檔案放在私有空間 knowledge，沒有公開網址；伺服器讀回來重算 SHA-256 一致才算「已核對」
create table if not exists public.platform_knowledge_files (
  id            uuid primary key default gen_random_uuid(),
  item_id       uuid not null references public.platform_knowledge_items(id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 200),
  mime          text not null default '' check (char_length(mime) <= 100),
  size_bytes    bigint not null check (size_bytes between 0 and 52428800),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path  text not null unique check (char_length(storage_path) between 1 and 400),
  status        text not null default 'pending' check (status in ('pending','verified','mismatch')),
  removed_at    timestamptz,                       -- 拿掉（不刪檔，檔案留在儲存空間）
  uploaded_by   uuid references auth.users(id),
  verified_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists platform_knowledge_files_item on public.platform_knowledge_files(item_id, created_at);
alter table public.platform_knowledge_files enable row level security;
-- 讀得到那條知識（RLS：平台負責人全部；其他平台管理員只有生效中、不是機密的）才讀得到它的附件
drop policy if exists platform_knowledge_files_read on public.platform_knowledge_files;
create policy platform_knowledge_files_read on public.platform_knowledge_files for select to authenticated
  using (exists (select 1 from public.platform_knowledge_items i where i.id = item_id));
revoke all on public.platform_knowledge_files from anon, authenticated;
grant all on public.platform_knowledge_files to service_role;
grant select on public.platform_knowledge_files to authenticated;
-- 新增、核對、拿掉都由伺服器做（先確認是平台負責人），登入者不能直接寫

insert into storage.buckets (id, name, public, file_size_limit)
values ('knowledge', 'knowledge', false, 52428800)
on conflict (id) do nothing;
-- 不開任何 storage 規則：只有伺服器能讀寫，畫面上只發 1 小時的下載連結
