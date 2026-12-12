-- =====================================================================
-- 第三方平台各自的同步開關（業主 2026-12-12：Buffer 近 30 天 API 額度用完，先暫停；Post for Me 照常）
--
--   * 平台：社群排程 Post for Me、Buffer（社群行銷）；粉專訊息 Facebook、Instagram（客戶）
--   * 每家商家、每個平台一列：同步開／關。沒有這一列＝關（新商家自己選要用哪個平台）
--   * 關掉的平台：開頁面自動更新、立即同步、每日保底都不會打它的 API
--   * 關掉不刪任何資料：帳號、貼文、發布結果、同步紀錄都留著，畫面照樣看得到
--   * 只有老闆（settings.manage）能切換；以使用者身分寫入，RLS 再檢查一次
-- =====================================================================

create table public.social_provider_settings (
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  provider      text not null check (provider in ('postforme','buffer','facebook','instagram')),
  sync_enabled  boolean not null default false,
  updated_by    uuid references auth.users(id),
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, provider)
);
create trigger social_provider_settings_touch before update on public.social_provider_settings for each row execute function public.touch_updated_at();

-- 這個平台屬於哪個功能：社群排程＝社群行銷，粉專訊息＝客戶
create or replace function public.sync_provider_module(p_provider text)
returns text language sql immutable as $$ select case when p_provider in ('facebook','instagram') then 'crm' else 'social' end $$;

alter table public.social_provider_settings enable row level security;
create policy social_provider_settings_read on public.social_provider_settings for select to authenticated
  using (public.can_use_module(tenant_id, public.sync_provider_module(provider)) or public.is_platform_admin());
create policy social_provider_settings_insert on public.social_provider_settings for insert to authenticated
  with check (public.can_use_module(tenant_id, public.sync_provider_module(provider)) and public.has_permission(tenant_id, 'settings.manage') and updated_by = auth.uid());
create policy social_provider_settings_update on public.social_provider_settings for update to authenticated
  using (public.can_use_module(tenant_id, public.sync_provider_module(provider)) and public.has_permission(tenant_id, 'settings.manage'))
  with check (public.can_use_module(tenant_id, public.sync_provider_module(provider)) and public.has_permission(tenant_id, 'settings.manage') and updated_by = auth.uid());

revoke all on public.social_provider_settings from anon, authenticated;
grant all on public.social_provider_settings to service_role;
grant execute on function public.sync_provider_module(text) to authenticated, service_role;
grant select on public.social_provider_settings to authenticated;
grant insert (tenant_id, provider, sync_enabled, updated_by) on public.social_provider_settings to authenticated;
grant update (sync_enabled, updated_by) on public.social_provider_settings to authenticated;

-- 已經在同步的商家照原樣：同步過 Post for Me、Meta 的維持開；Buffer 依業主要求先關（資料保留）
insert into public.social_provider_settings (tenant_id, provider, sync_enabled)
select distinct tenant_id, 'postforme', true from public.social_sync_runs where provider = 'postforme'
on conflict (tenant_id, provider) do nothing;
insert into public.social_provider_settings (tenant_id, provider, sync_enabled)
select distinct tenant_id, 'buffer', false from public.social_sync_runs where provider = 'buffer'
on conflict (tenant_id, provider) do nothing;
insert into public.social_provider_settings (tenant_id, provider, sync_enabled)
select distinct r.tenant_id, p.provider, true from public.inbox_sync_runs r cross join (values ('facebook'), ('instagram')) as p(provider) where r.source = 'meta'
on conflict (tenant_id, provider) do nothing;
