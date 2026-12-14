import type { TenantContext } from "@/lib/tenant";
import type { HomeCard, HomeView, IndustryConfig } from "./config";

/**
 * 角色首頁與選單版面（F2，取代原本寫死的「是不是美業」判斷）。
 *
 * 產業設定檔的 home 決定首頁類型；每種類型在這裡有一組預設值（選單順序、手機分頁、各角色首頁卡片、共用頁面稱呼）。
 * 設定檔有寫的項目以設定檔為準，沒寫的用預設值。所以已開通的美業商家（第 1、2 版設定沒有新項目）畫面完全不變，
 * 之後新版模板可以只改設定檔就調整卡片順序，不用改程式。
 *
 * 這裡不碰資料庫，選單、首頁、單元測試共用。能不能看資料仍由資料庫（RLS、函式）決定，卡片只是版面。
 */

type Preset = {
  /** 這個人要能用這個功能（商家有開通＋角色有權限），才走這個版面；否則用一般版面 */
  requires: string;
  nav_first: string[];
  mobile_tabs: string[];
  apply_labels: boolean;
  home_cards: Record<HomeView, HomeCard[]>;
};

export const HOME_PRESETS: Record<NonNullable<IndustryConfig["home"]>, Preset> = {
  // 美業（交接文件「四種角色」）：預約排第一、手機中間是「新增」、客戶改叫顧客
  beauty: {
    requires: "booking",
    nav_first: ["booking"],
    mobile_tabs: ["home", "booking", "new", "crm", "more"],
    apply_labels: true,
    home_cards: {
      owner: ["quick", "owner_kpi", "todo", "sources", "share_link", "today_list"],
      manager: ["quick", "todo", "stats", "today_list"],
      staff: ["quick", "next", "today_list"],
      solo: ["quick", "next", "todo", "today_list", "sources", "share_link"],
    },
  },
};

export type RoleLayout = {
  home: NonNullable<IndustryConfig["home"]>;
  navFirst: string[];
  mobileTabs: string[];
  cards: Record<HomeView, HomeCard[]>;
};

/** 這個人在這家商家用哪個版面；null＝一般版面（跟 F2 之前一模一樣） */
export function resolveRoleLayout(ctx: TenantContext): RoleLayout | null {
  const c = ctx.tenant.industryConfig;
  if (!c.home) return null;
  const p = HOME_PRESETS[c.home];
  if (!p || !ctx.activeModules.has(p.requires) || !ctx.permissions.has(`module.${p.requires}`)) return null;
  return {
    home: c.home,
    navFirst: c.nav_first ?? p.nav_first,
    mobileTabs: c.mobile_tabs ?? p.mobile_tabs,
    cards: { ...p.home_cards, ...(c.home_cards ?? {}) } as Record<HomeView, HomeCard[]>,
  };
}

/** 共用頁面要不要用產業稱呼：設定檔寫了就照寫的，沒寫看首頁類型的預設（美業是），都沒有就不用 */
export function labelsApply(c: IndustryConfig) {
  return c.apply_labels ?? (c.home ? HOME_PRESETS[c.home]?.apply_labels ?? false : false);
}

/** 客戶的稱呼：美業是「顧客」，其他產業維持「客戶」（非美業畫面不變） */
export function customerWord(ctx: TenantContext) {
  const c = ctx.tenant.industryConfig;
  return labelsApply(c) ? (c.customer_label ?? "客戶") : "客戶";
}
