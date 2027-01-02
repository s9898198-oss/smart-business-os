import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toLang, translator } from "@/lib/i18n";
import { EN } from "@/lib/i18n/en";

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.tsx$/.test(e.name) ? [join(dir, e.name)] : []);
const holes = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();

describe("中英文顯示", () => {
  it("預設是中文：沒選過、或 cookie 內容不對，畫面文字一字不變", () => {
    expect(toLang(undefined)).toBe("zh");
    expect(toLang("fr")).toBe("zh");
    const t = translator("zh");
    for (const k of Object.keys(EN)) expect(t(k)).toBe(k);
    expect(t("返回{name}", { name: "串接管理" })).toBe("返回串接管理");
  });
  it("英文：有翻譯就換，沒翻譯的照樣顯示原文", () => {
    const t = translator("en");
    expect(t("返回{name}", { name: "Inbox" })).toBe("Back to Inbox");
    expect(t("這句沒有翻譯")).toBe("這句沒有翻譯");
  });
  it("英文裡沒有漏翻的中文，{變數} 兩邊一致", () => {
    for (const [zh, en] of Object.entries(EN)) {
      expect(en, zh).not.toMatch(/[\u4e00-\u9fff]/);
      for (const h of holes(en)) expect(holes(zh), zh).toContain(h);
    }
  });
  it("畫面上用到的每一句都有英文", () => {
    const missing = new Set<string>();
    for (const f of files("src")) {
      const src = readFileSync(f, "utf8");
      if (!src.includes("@/lib/i18n") && !src.includes("useT")) continue;
      for (const m of src.matchAll(/\bt[r]?\((?:[^"`()]*\? )?"([^"]*[\u4e00-\u9fff][^"]*)"(?: : "([^"]*[\u4e00-\u9fff][^"]*)")?/g)) for (const s of [m[1], m[2]]) if (s && !(s in EN)) missing.add(`${f}: ${s}`);
    }
    expect([...missing]).toEqual([]);
  });
});
