import type { NavItem } from "@/components/shell";
import type { TenantContext } from "@/lib/tenant";
import { todayTaipei } from "@/components/ui/misc";

/** 只給我們自己用的功能（放在總平台），商家選單裡永遠不顯示，連「未開通」也不列 */
const PLATFORM_ONLY = new Set(["knowledge"]);

/**
 * 「未開通」功能滑鼠移上去時的介紹：讓商家知道開通後能幫他什麼。
 * 這裡沒寫的，就用功能目錄裡的簡短說明。
 */
const LOCKED_PITCH: Record<string, string> = {
  booking: "24 小時開放預約，顧客隨時查詢空檔，系統自動提醒。",
  ai_chat: "即時回覆顧客詢問，減少等待時間，提升服務效益。",
};

/** 依「商家授權 × 角色權限」組出選單。伺服器端仍會再檢查一次，選單只是體驗。 */
export function buildTenantNav(ctx: TenantContext) {
  const base = `/app/${ctx.tenant.slug}`;
  const today = todayTaipei();
  const usable = ctx.modules.filter((m) => ctx.activeModules.has(m.key) && ctx.permissions.has(`module.${m.key}`));
  const expired = ctx.modules.filter((m) => {
    const e = ctx.entitlements.find((x) => x.module_key === m.key);
    return e && e.status !== "suspended" && e.expires_on && e.expires_on < today && ctx.permissions.has(`module.${m.key}`);
  });
  const isOwnerish = ctx.permissions.has("settings.manage");
  const locked = isOwnerish
    ? ctx.modules
        .filter((m) => !usable.includes(m) && !expired.includes(m) && m.dev_status !== "retired" && !PLATFORM_ONLY.has(m.key))
        .map((m) => ({ label: m.name, note: LOCKED_PITCH[m.key] ?? m.description ?? "" }))
    : [];

  const home: NavItem = { href: base, label: "今日總覽", icon: "home", exact: true };
  // 客戶底下有子選單：新增客戶、客戶名單、粉專訊息（同一個授權，跟著客戶一起顯示或隱藏）
  const subMenus: Record<string, NavItem[]> = {
    crm: [
      { href: `${base}/crm/new`, label: "新增客戶", icon: "add" },
      { href: `${base}/crm`, label: "客戶名單", icon: "crm" },
      { href: `${base}/crm/inbox`, label: "粉專訊息", icon: "chat" },
    ],
  };
  const moduleItems: NavItem[] = usable.map((m) => ({ href: `${base}/${m.key}`, label: m.name, icon: m.key, children: subMenus[m.key] }));
  const expiredItems: NavItem[] = expired.map((m) => ({ href: `${base}/${m.key}`, label: m.name, icon: m.key, hint: "已到期" }));
  const manage: NavItem[] = [
    ...(ctx.permissions.has("staff.manage") ? [{ href: `${base}/staff`, label: "員工", icon: "staff" }] : []),
    ...(ctx.permissions.has("settings.manage") ? [{ href: `${base}/settings/${ctx.tenant.id}`, label: "商家設定", icon: "settings" }] : []),
    ...(ctx.permissions.has("integrations.manage") ? [{ href: `${base}/integrations`, label: "串接管理", icon: "settings" }] : []),
    ...(ctx.permissions.has("audit.read") ? [{ href: `${base}/audit`, label: "操作紀錄", icon: "audit" }] : []),
    // 權限測試是開發用的頁面（業主 12/13：商家不用），只留在平台自己的工作區
    ...(ctx.tenant.isPlatform ? [{ href: `${base}/permission-test`, label: "權限測試", icon: "test" }] : []),
    { href: `/account?next=${encodeURIComponent(base)}`, label: "帳號安全", icon: "test" },
  ];
  const nav = [home, ...moduleItems, ...expiredItems];
  const mobileTabs: NavItem[] = [home, ...[...moduleItems, ...expiredItems].slice(0, 3), { href: `${base}/more`, label: "更多", icon: "more" }];
  const moreItems: NavItem[] = [...[...moduleItems, ...expiredItems].slice(3), ...manage, { href: "/select", label: "切換工作區", icon: "grid" }];
  return { nav, manage, locked, mobileTabs, moreItems };
}
