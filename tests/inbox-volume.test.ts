import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { loadInboxVolume, type InboxVolume } from "@/lib/inbox/volume";
import { InboxVolumeSection } from "@/components/inbox-volume";

const ctx = { tenant: { id: "shop-a" }, activeModules: new Set(["crm"]), permissions: new Set(["module.crm"]) };
const now = new Date("2026-12-31T16:03:00.000Z"); // 台北 1/1 00:03

function fixture(fb = 1200, ig: number | null = 37) {
  const requests: Request[] = [];
  const db = createClient("https://example.invalid", "test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        const platform = new URL(request.url).searchParams.get("platform");
        const count = platform === "eq.facebook" ? fb : ig;
        return count === null ? new Response(null, { status: 403 })
          : new Response(null, { headers: { "content-range": `*/${count}` } });
      },
    },
  });
  return { db, requests };
}

const render = (volume: InboxVolume, orderQuery?: Record<string, string>) =>
  renderToStaticMarkup(createElement(InboxVolumeSection, { volume, slug: "demo", canOrders: true, orderQuery }));

describe("訊息統計", () => {
  it("兩個平台各取一次精確則數，限本商家、客人傳入，超過千則也不截斷", async () => {
    const { db, requests } = fixture();
    const result = await loadInboxVolume(db, ctx, "today", now);
    expect(result).toEqual({ period: "today", facebook: 1200, instagram: 37, total: 1237 });
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      const url = new URL(req.url);
      expect(req.method).toBe("HEAD");
      expect(req.headers.get("prefer")).toContain("count=exact");
      expect(url.pathname).toBe("/rest/v1/inbox_messages");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        select: "id", tenant_id: "eq.shop-a", direction: "eq.in", by_system: "eq.false",
      });
    }
    expect(requests.map(r => new URL(r.url).searchParams.get("platform")).sort()).toEqual(["eq.facebook", "eq.instagram"]);
  });

  it.each([
    ["today", "2027-01-01"], ["week", "2026-12-26"], ["month", "2027-01-01"], ["all", null],
  ])("台北跨年 %s 起訖一致", async (period, day) => {
    const { db, requests } = fixture();
    expect((await loadInboxVolume(db, ctx, period, now))?.period).toBe(period);
    for (const req of requests) {
      const times = new URL(req.url).searchParams.getAll("sent_at");
      expect(times).toEqual([`lte.${now.toISOString()}`, ...(day ? [`gte.${day}T00:00:00+08:00`] : [])]);
    }
  });

  it("本月從台北月初開始，未知或重複的參數回到今天", async () => {
    const { db, requests } = fixture();
    await loadInboxVolume(db, ctx, "month", new Date("2026-12-13T00:00:00Z"));
    expect(new URL(requests[0].url).searchParams.getAll("sent_at")).toContain("gte.2026-12-01T00:00:00+08:00");
    for (const raw of [undefined, "90d", ["all", "month"]]) {
      expect((await loadInboxVolume(db, ctx, raw, now))?.period).toBe("today");
    }
  });

  it("未開通或無權限都不查訊息", async () => {
    const { db, requests } = fixture();
    for (const field of ["activeModules", "permissions"]) {
      expect(await loadInboxVolume(db, { ...ctx, [field]: new Set<string>() }, "all", now)).toBeNull();
    }
    expect(requests).toHaveLength(0);
  });

  it("三格依序顯示 FB、IG、總數，只用則數並呈現占比與差距", () => {
    const html = render({ period: "today", facebook: 45, instagram: 75, total: 120 });
    expect(html.match(/<dt\b/g)).toHaveLength(3);
    expect(html).toMatch(/FB 訊息.*45 則.*37\.5%.*IG 訊息.*75 則.*62\.5%.*訊息總數.*120 則.*IG 多 30 則/);
    expect(html).not.toContain("私訊等回覆");
    expect(html).toContain("inbox?f=waiting");
  });

  it("四捨五入後占比合計仍為 100%，少量來訊也不顯示成 0%", () => {
    const html = render({ period: "today", facebook: 1, instagram: 15, total: 16 });
    expect(html).toContain("占 6.3%");
    expect(html).toContain("占 93.7%");
    const small = render({ period: "all", facebook: 1, instagram: 9999, total: 10000 });
    expect(small).toContain("占不到 0.1%");
    expect(small).toContain("占逾 99.9%");
  });

  it("兩邊都是零或平手時，不會誤報領先", () => {
    const empty = render({ period: "week", facebook: 0, instagram: 0, total: 0 });
    expect(empty.match(/0 則/g)).toHaveLength(3);
    expect(empty).not.toMatch(/NaN|Infinity|%|多 0 則/);
    expect(render({ period: "month", facebook: 8, instagram: 8, total: 16 })).toContain("兩邊一樣多");
  });

  it("單一平台有來訊，報價頁切換期間會保留分頁和案件月份", () => {
    const html = render({ period: "all", facebook: 12, instagram: 0, total: 12 }, { tab: "cases", month: "2026-12" });
    expect(html).toContain("FB 多 12 則");
    expect(html).toContain("占 100%");
    expect(html).toContain("/app/demo/order?tab=cases&amp;month=2026-12&amp;period=week");
    expect(html).toContain("todo=followup&amp;from=order");
  });

  it("放在粉專訊息頁時，切換期間留在粉專訊息並保留篩選和搜尋", () => {
    const html = renderToStaticMarkup(createElement(InboxVolumeSection, {
      volume: { period: "today", facebook: 3, instagram: 1, total: 4 }, slug: "demo", canOrders: false, inboxQuery: { f: "waiting", q: "睫毛" },
    }));
    expect(html).toContain(`/app/demo/crm/inbox?f=waiting&amp;q=${encodeURIComponent("睫毛")}&amp;period=month`);
    expect(html).toContain("/app/demo/crm/inbox?f=waiting\"");
    expect(html).not.toContain("待收款");
    expect(html).not.toContain("from=order");
  });

  it("一邊讀取失敗，只顯示另一邊的數字，不把失敗當零或報錯總數", async () => {
    const { db } = fixture(12, null);
    const result = await loadInboxVolume(db, ctx, "all", now);
    expect(result).toEqual({ period: "all", facebook: 12, instagram: null, total: null });
    const html = render(result!);
    expect(html).toContain("12 則");
    expect(html).toContain("無法加總");
    expect(html).not.toMatch(/100%|0 則|多 12 則/);
  });
});
