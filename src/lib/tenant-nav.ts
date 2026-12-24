import type { NavItem } from "@/components/shell";
import type { TenantContext } from "@/lib/tenant";
import { todayTaipei } from "@/components/ui/misc";
import { bookingRole, canUseBookingPage, homeLabel } from "@/lib/booking";
import { customerWord, labelsApply, resolveRoleLayout } from "@/lib/industry/layout";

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

/**
 * 排在選單最前面的功能（設定檔 nav_first）可以有自己的子選單、手機分頁短名稱、「＋新增」去哪裡，
 * 也可以把自己的子功能收進來（預約把「線上預約頁」收成子選單，不另列一項）。
 * more：放進手機「更多」的子選單項目（主頁、新增已經在底部分頁上，不重複放）。
 */
type Featured = { item: NavItem; tab: string; newHref?: string; more: NavItem[]; absorbs: string[] };
const FEATURED: Record<string, (ctx: TenantContext, base: string) => Featured> = {
  booking: (ctx, base) => {
    const main = bookingRole(ctx) === "staff" ? "我的預約" : "預約總表";
    const setup = ctx.permissions.has("booking.setup");
    const extra: NavItem[] = [
      ...(setup ? [{ href: `${base}/booking/services`, label: "服務項目", icon: "catalog" }, { href: `${base}/booking/staff`, label: "人員與班表", icon: "staff" }] : []),
      ...(setup && canUseBookingPage(ctx) ? [{ href: `${base}/booking/links`, label: "線上預約", icon: "chat" }] : []),
    ];
    return {
      item: { href: `${base}/booking`, label: main, icon: "booking", children: [{ href: `${base}/booking/new`, label: "新增預約", icon: "add" }, { href: `${base}/booking`, label: main, icon: "booking" }, ...extra] },
      tab: "預約", newHref: `${base}/booking/new`, more: extra, absorbs: ["booking_page"],
    };
  },
};

/** 報價試算排到最後；同時有案件的話，案件移到報價試算原本的位置。沒開報價試算的商家順序不變。 */
function demoteQuote(items: NavItem[]): NavItem[] {
  const at = items.findIndex((i) => i.icon === "quote");
  if (at < 0) return items;
  const quote = items[at], order = items.find((i) => i.icon === "order");
  const rest = items.filter((i) => i !== quote && i !== order);
  if (order) rest.splice(at, 0, order);
  return [...rest, quote];
}

/** 依「商家授權 × 角色權限」組出選單。伺服器端仍會再檢查一次，選單只是體驗。 */
export function buildTenantNav(ctx: TenantContext, opts: { solo?: boolean } = {}) {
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

  // 產業稱呼（設定檔 apply_labels，美業預設是）：客戶改叫顧客。沒設定的產業不走這段，選單維持原樣。
  const config = ctx.tenant.industryConfig;
  if (labelsApply(config)) {
    const word = customerWord(ctx);
    moduleItems = moduleItems.map((m) => m.icon === "crm"
      ? { ...m, label: word, children: [{ href: `${base}/crm`, label: `${word}名單`, icon: "crm" }, ...(m.children ?? []).filter((c) => c.href !== `${base}/crm`).map((c) => c.href === `${base}/crm/new` ? { ...c, label: `新增${word}` } : c)] }
      : m);
  }

  // 角色版面（設定檔 home，目前只有美業，而且這個人要能用預約）：首頁名稱跟著角色、指定的功能排最前面、手機分頁照設定檔。
  // 一般商家（layout＝null）完全不走這段，選單維持原樣。
  const layout = resolveRoleLayout(ctx);
  const featured = new Map<string, Featured>();
  if (layout) {
    home.label = homeLabel(bookingRole(ctx), !!opts.solo);
    const first: NavItem[] = [];
    for (const key of layout.navFirst) {
      const plain = moduleItems.find((m) => m.icon === key);
      if (!plain) continue;
      const f = FEATURED[key]?.(ctx, base);
      if (f) featured.set(key, f);
      first.push(f?.item ?? plain);
    }
    const absorbed = new Set([...featured.values()].flatMap((f) => f.absorbs));
    moduleItems = [...first, ...moduleItems.filter((m) => !layout.navFirst.includes(m.icon) && !absorbed.has(m.icon))];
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
  // 手機底部只有三格放功能。報價試算還沒開發（目前是空殼頁），不占位置：有案件功能就由「報價與案件」頂上原本那格，
  // 報價試算排到最後，通常會收進「更多」（業主 12/24：底部的報價試算用不到、找不到案件）
  const mobileItems = demoteQuote([...moduleItems, ...expiredItems]);
  let mobileTabs: NavItem[] = [home, ...mobileItems.slice(0, 3), more];
  let moreItems: NavItem[] = [...mobileItems.slice(3), ...manage, { href: "/select", label: "切換工作區", icon: "grid" }];
  if (layout) {
    // 手機底部分頁照設定檔（美業：今日／預約／＋新增／顧客／更多）。沒開通或沒權限的功能直接略過，不會出現空分頁。
    const newHref = featured.get(layout.navFirst[0])?.newHref;
    const tabs: NavItem[] = layout.mobileTabs.flatMap((t): NavItem[] => {
      if (t === "home") return [home];
      if (t === "more") return [more];
      if (t === "new") return newHref ? [{ href: newHref, label: "新增", icon: "add" }] : [];
      const m = moduleItems.find((x) => x.icon === t);
      return m ? [{ ...m, label: featured.get(t)?.tab ?? m.label, children: undefined }] : [];
    });
    // 「更多」一定要在（員工、商家設定、帳號安全都在裡面）
    mobileTabs = tabs.includes(more) ? tabs : [...tabs.slice(0, 4), more];
    const inTabs = new Set(layout.mobileTabs);
    moreItems = [
      ...[...featured.entries()].filter(([k]) => inTabs.has(k)).flatMap(([, f]) => f.more),
      ...moduleItems.filter((m) => !inTabs.has(m.icon)),
      ...expiredItems, ...manage, { href: "/select", label: "切換工作區", icon: "grid" },
    ];
  }
  return { nav, manage, locked, mobileTabs, moreItems };
}
