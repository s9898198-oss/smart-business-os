import { EN } from "./en";

/**
 * 顯示語言：預設中文，使用者在登入頁或「帳號安全」按 English 才會切換，只記在這台裝置。
 * 原文（中文）就是查詢的鍵；英文還沒翻到的字會照樣顯示中文，不會出現空白或代號。
 * 目前翻譯範圍：登入、選單、首頁、客戶名單、串接管理、粉專訊息（Meta 應用程式審查會看到的流程）。
 */
export type Lang = "zh" | "en";
export const LANG_COOKIE = "bos_lang";
export const toLang = (v: unknown): Lang => (v === "en" ? "en" : "zh");

export type T = (text: string, vars?: Record<string, string | number>) => string;

export function translator(lang: Lang): T {
  return (text, vars) => {
    const base = lang === "en" ? EN[text] ?? text : text;
    return vars ? base.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : base;
  };
}
