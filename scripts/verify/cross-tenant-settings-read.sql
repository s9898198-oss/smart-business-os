-- 06 跨商家讀取單筆商家設定：用你 sbos-test 裡兩家真實測試商家驗證
-- 只讀取、不修改任何資料。暫存表在這次執行結束後自動消失。
drop table if exists pg_temp.v_ctx;
drop table if exists pg_temp.v_result;
create temp table v_ctx as
with ad as (
  select t.id, t.name, t.contact_phone from public.tenants t
  where t.industry_key = 'marketing_social' order by t.created_at desc limit 1
), car as (
  select t.id, t.name, t.contact_phone from public.tenants t where t.slug = 'test-car-a'
), own as (
  select m.tenant_id, m.user_id, u.email from public.memberships m
  join public.roles r on r.id = m.role_id and r.key = 'owner'
  join auth.users u on u.id = m.user_id
  where m.status = 'active'
    -- 排除平台管理員：平台管理員本來就看得到所有商家，不能代表一般老闆
    and not exists (select 1 from public.platform_staff ps where ps.user_id = m.user_id)
)
select '廣告行銷老闆 讀 汽車美容 A' as 方向,
       (select email from own where tenant_id = ad.id order by email limit 1) as 登入者,
       (select user_id from own where tenant_id = ad.id order by email limit 1) as uid,
       ad.id as 自己商家, car.id as 對方商家, car.name as 對方店名, car.contact_phone as 對方電話
from ad, car
union all
select '汽車美容 A 老闆 讀 廣告行銷',
       (select email from own where tenant_id = car.id order by email limit 1),
       (select user_id from own where tenant_id = car.id order by email limit 1),
       car.id, ad.id, ad.name, ad.contact_phone
from ad, car;
create temp table v_result (方向 text, 登入者 text, 測試項目 text, 應該 text, 實際 text, 結果 text);
grant select on v_ctx to authenticated;
grant insert on v_result to authenticated;

do $$
declare c record; n int; js jsonb; mine text;
begin
  for c in select * from v_ctx loop
    if c.uid is null then
      insert into v_result values (c.方向, '(找不到一般老闆帳號)', '前置檢查', '有一位不是平台管理員的老闆', '沒有', '無法測試');
      continue;
    end if;
    perform set_config('request.jwt.claims',
      json_build_object('sub', c.uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    execute 'set local role authenticated';

    select count(*) into n from public.tenants where id = c.對方商家;
    insert into v_result values (c.方向, c.登入者, '用對方商家編號讀整筆商家設定', '0 筆', n || ' 筆', case when n = 0 then '通過' else '失敗' end);

    select count(*) into n from public.tenant_branding where tenant_id = c.對方商家;
    insert into v_result values (c.方向, c.登入者, '讀對方品牌設定（顯示名稱、顏色、標誌）', '0 筆', n || ' 筆', case when n = 0 then '通過' else '失敗' end);

    select count(*) into n from public.tenants where name = c.對方店名;
    insert into v_result values (c.方向, c.登入者, '用對方店名反查', '0 筆', n || ' 筆', case when n = 0 then '通過' else '失敗' end);

    if c.對方電話 is not null then
      select count(*) into n from public.tenants where contact_phone = c.對方電話;
      insert into v_result values (c.方向, c.登入者, '用對方電話反查', '0 筆', n || ' 筆', case when n = 0 then '通過' else '失敗' end);
    else
      insert into v_result values (c.方向, c.登入者, '用對方電話反查', '0 筆', '對方還沒填電話', '略過');
    end if;

    select count(*) into n from public.tenants t
      where position(c.對方店名 in t::text) > 0 or (c.對方電話 is not null and position(c.對方電話 in t::text) > 0);
    insert into v_result values (c.方向, c.登入者, '讀全部商家，內容出現對方店名或電話', '0 筆', n || ' 筆', case when n = 0 then '通過' else '失敗' end);

    js := public.my_tenant_access(c.對方商家);
    insert into v_result values (c.方向, c.登入者, '查自己在對方商家的權限', '不是成員、沒有權限', js::text,
      case when js = '{"is_member":false,"permissions":[],"active_modules":[]}'::jsonb then '通過' else '失敗' end);

    select coalesce(contact_phone, '(沒填電話)') into mine from public.tenants where id = c.自己商家;
    insert into v_result values (c.方向, c.登入者, '對照組：讀自己的商家設定', '讀得到', coalesce(mine, '讀不到'), case when mine is not null then '通過' else '失敗' end);

    execute 'reset role';
    perform set_config('request.jwt.claims', '', true);
  end loop;
end $$;

select 方向, 登入者, 測試項目, 應該, 實際, 結果 from v_result;
