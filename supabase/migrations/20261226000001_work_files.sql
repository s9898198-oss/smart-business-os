-- =====================================================================
-- 作品檔案（搬遷均祐企業 2026-12-12）：社群圖文工作室「作品」資料夾搬到有權限保護的雲端
--
--   * 一批作品（work_batches）＝工作室一次產出的資料夾：品牌／帳號、製作時間、需求、風格、比例，可以掛到案件
--   * 每個檔案（work_files）：貼文圖、文案、企劃檔（plan.json）、客戶參考圖；記檔案大小與 SHA-256
--   * 檔案放在私有儲存空間 works：沒有任何公開網址，只能由伺服器確認權限後發短效連結
--   * 上傳：伺服器先確認權限、建好紀錄，再發「一次性上傳權杖」；瀏覽器直接把檔案傳到儲存空間
--   * 對帳：伺服器把雲端上的檔案讀回來重算 SHA-256，跟原檔一致才標「已核對」
--   * 縮圖在瀏覽器產生（480px WebP），列表只載縮圖，原圖點開才載
--   * 不刪除：同名檔案內容換了，舊檔留在儲存空間，紀錄改指新檔
--   * 寫入只能由伺服器（service_role）；登入者只能把一批作品掛到案件
-- =====================================================================

create table public.work_batches (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  brand       text not null default '' check (char_length(brand) <= 120),        -- 上一層資料夾（例：@owl.27978939、森入·植覺）
  folder      text not null check (char_length(folder) between 1 and 160),      -- 這一批的資料夾名稱（例：2026-12-05_18-08-02-0a8db02f）
  account     text not null default '' check (char_length(account) <= 120),      -- IG 帳號（沒有 @）
  order_id    uuid,
  made_at     timestamptz,
  kind        text not null default '' check (char_length(kind) <= 20),
  ratio       text not null default '' check (char_length(ratio) <= 20),
  style       text not null default '' check (char_length(style) <= 4000),
  brief       text not null default '' check (char_length(brief) <= 8000),
  plan_ref    text not null default '' check (char_length(plan_ref) <= 100),
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, brand, folder),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id)
);
create index work_batches_order on public.work_batches(tenant_id, order_id);
create trigger work_batches_touch before update on public.work_batches for each row execute function public.touch_updated_at();

create table public.work_files (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  batch_id      uuid not null,
  name          text not null check (char_length(name) between 1 and 200),
  role          text not null check (role in ('post','caption','plan','reference','other')),
  seq           int check (seq is null or seq between 1 and 999),                 -- 第幾則貼文（01.png、01.txt）
  mime          text not null default '' check (char_length(mime) <= 100),
  size_bytes    bigint not null check (size_bytes between 0 and 52428800),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path  text not null check (char_length(storage_path) <= 300),
  thumb_path    text check (thumb_path is null or char_length(thumb_path) <= 300),
  status        text not null default 'pending' check (status in ('pending','verified','mismatch')),
  title         text not null default '' check (char_length(title) <= 200),
  caption       text not null default '' check (char_length(caption) <= 6000),
  uploaded_by   uuid references auth.users(id),
  created_at    timestamptz not null default now(),
  verified_at   timestamptz,
  unique (batch_id, name),
  foreign key (tenant_id, batch_id) references public.work_batches(tenant_id, id) on delete cascade
);
create index work_files_batch on public.work_files(tenant_id, batch_id, role, seq);

alter table public.work_batches enable row level security;
alter table public.work_files   enable row level security;

create policy work_batches_read on public.work_batches for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
create policy work_files_read on public.work_files for select to authenticated
  using (public.can_use_module(tenant_id, 'social') or public.is_platform_admin());
-- 掛到案件：同商家、可用社群功能；案件屬於同一家由外鍵（含 tenant_id）保證
create policy work_batches_link on public.work_batches for update to authenticated
  using (public.can_use_module(tenant_id, 'social')) with check (public.can_use_module(tenant_id, 'social'));

revoke all on public.work_batches, public.work_files from anon, authenticated;
grant all on public.work_batches, public.work_files to service_role;
grant select on public.work_batches, public.work_files to authenticated;
grant update (order_id) on public.work_batches to authenticated;

-- 私有儲存空間：沒有給登入者任何規則，只有伺服器能讀寫（上傳靠伺服器發的一次性權杖）
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('works', 'works', false, 52428800,
        array['image/png','image/jpeg','image/webp','image/gif','video/mp4','video/quicktime','text/plain','application/json','application/octet-stream'])
on conflict (id) do nothing;
