-- =====================================================================
-- 兩步驟驗證改成「自己選擇要不要開」（D-036）
-- 規則：有開（有已驗證的驗證器）的人，這次登入一定要通過驗證才算數；
--       沒開的人，只用密碼登入就能使用自己的權限。
-- 平台管理員、老闆也一樣，由本人決定。
-- =====================================================================

-- 這個人目前的登入是否滿足他自己的兩步驟設定
create or replace function public.mfa_satisfied()
returns boolean language sql stable security definer set search_path = public, auth as $$
  select public.current_aal() = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
$$;
revoke execute on function public.mfa_satisfied() from anon, public;
grant execute on function public.mfa_satisfied() to authenticated, service_role;

create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.platform_staff
    where user_id = auth.uid() and platform_role in ('owner','admin')
  ) and public.mfa_satisfied()
$$;

-- 有開兩步驟但這次只用密碼登入 → 連自己商家都看不到（防止密碼外流時被讀資料）
create or replace function public.is_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    where m.tenant_id = p_tenant and m.user_id = auth.uid()
      and m.status = 'active' and t.status in ('trial','active')
  ) and public.mfa_satisfied()
$$;

create or replace function public.has_permission(p_tenant uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    join public.roles r on r.id = m.role_id
    join public.role_permissions rp on rp.role_id = r.id
    where m.tenant_id = p_tenant and m.user_id = auth.uid()
      and m.status = 'active' and t.status in ('trial','active')
      and rp.permission_key = p_perm
  ) and public.mfa_satisfied()
$$;

comment on column public.roles.requires_mfa is '保留欄位：改為「建議開啟」，不再強制（D-036）';
