import type { NavItem } from "@/components/shell";
import type { TenantContext } from "@/lib/tenant";
import { todayTaipei } from "@/components/ui/misc";
import { bookingRole, canUseBooking, canUseBookingPage, homeLabel } from "@/lib/booking";

// F1（PR 37 合併時，origin/main 428f865）的選單程式原封不動留一份，F2 的單元測試拿來比對新舊選單。不要修改。
const isBeautyMode = (ctx: TenantContext) => ctx.tenant.industryConfig.home === "beauty" && canUseBooking(ctx);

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

/**
 * 「未開通」清單的對外名稱：預約管理＋線上預約頁對還沒開通的商家是同一個賣點，
 * 維持原本的「線上預約」一項（業主 12/14 驗收：非美業舊店的未開通清單不要變）。功能目錄裡的名稱不受影響。
 */
const LOCKED_LABEL: Record<string, string> = { booking: "線上預約" };
/** 要先有另一個功能才有意義的子功能：主功能還沒開通時，不在未開通清單另列一項 */
const LOCKED_UNDER: Record<string, string> = { booking_page: "booking" };

/** 依「商家授權 × 角色權限」組出選單。伺服器端仍會再檢查一次，選單只是體驗。 */
export function buildTenantNavF1(ctx: TenantContext, opts: { solo?: boolean } = {}) {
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
        .filter((m) => !LOCKED_UNDER[m.key] || usable.some((u) => u.key === LOCKED_UNDER[m.key]))
        .map((m) => ({ label: LOCKED_LABEL[m.key] ?? m.name, note: LOCKED_PITCH[m.key] ?? m.description ?? "" }))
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
  let moduleItems: NavItem[] = usable.map((m) => ({ href: `${base}/${m.key}`, label: m.name, icon: m.key, children: subMenus[m.key] }));

  // 美業版面（產業模板 home=beauty 且能用預約）：首頁名稱跟著角色、預約排第一、客戶改叫顧客、手機中間是「新增」。
  // 其他產業完全不走這段，選單維持原樣。
  const beauty = isBeautyMode(ctx);
  if (beauty) {
    const role = bookingRole(ctx);
    const setup = ctx.permissions.has("booking.setup");
    home.label = homeLabel(role, !!opts.solo);
    const bookingItem: NavItem = {
      href: `${base}/booking`, label: role === "staff" ? "我的預約" : "預約總表", icon: "booking",
      children: [
        { href: `${base}/booking/new`, label: "新增預約", icon: "add" },
        { href: `${base}/booking`, label: role === "staff" ? "我的預約" : "預約總表", icon: "booking" },
        ...(setup ? [{ href: `${base}/booking/services`, label: "服務項目", icon: "catalog" }, { href: `${base}/booking/staff`, label: "人員與班表", icon: "staff" }] : []),
        ...(setup && canUseBookingPage(ctx) ? [{ href: `${base}/booking/links`, label: "線上預約", icon: "chat" }] : []),
      ],
    };
    const customerLabel = ctx.tenant.industryConfig.customer_label ?? "顧客";
    moduleItems = [
      bookingItem,
      ...moduleItems.filter((m) => m.icon !== "booking" && m.icon !== "booking_page").map((m) => m.icon === "crm"
        ? { ...m, label: customerLabel, children: [{ href: `${base}/crm`, label: `${customerLabel}名單`, icon: "crm" }, ...(m.children ?? []).filter((c) => c.href !== `${base}/crm`)] }
        : m),
    ];
  }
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
  const more: NavItem = { href: `${base}/more`, label: "更多", icon: "more" };
  let mobileTabs: NavItem[] = [home, ...[...moduleItems, ...expiredItems].slice(0, 3), more];
  let moreItems: NavItem[] = [...[...moduleItems, ...expiredItems].slice(3), ...manage, { href: "/select", label: "切換工作區", icon: "grid" }];
  if (beauty) {
    // 美業手機：今日／預約／＋新增／顧客／更多（依交接文件四種角色畫面）
    const [bookingItem, ...rest] = moduleItems;
    const crm = rest.find((m) => m.icon === "crm");
    const tabs = [home, { ...bookingItem, label: "預約", children: undefined }, { href: `${base}/booking/new`, label: "新增", icon: "add" }, ...(crm ? [{ ...crm, children: undefined }] : []), more];
    mobileTabs = tabs;
    moreItems = [...(bookingItem.children ?? []).filter((c) => !["新增預約", "預約總表", "我的預約"].includes(c.label)), ...rest.filter((m) => m !== crm), ...expiredItems, ...manage, { href: "/select", label: "切換工作區", icon: "grid" }];
  }
  return { nav, manage, locked, mobileTabs, moreItems };
}
