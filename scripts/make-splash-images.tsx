/**
 * 產生 iPhone 啟動圖（public/splash/*.png）：跟網頁開場動畫的第一格一模一樣（同樣的 BOS 字標、大小、位置、底部小字）。
 * 改了字標、開場畫面的大小或位置、或深淺色的顏色後，重跑一次：
 *   CHROME_PATH=/path/to/chrome npm run splash:images
 * 已經加到主畫面的 iPhone 要刪掉圖示、重新加入，才會換成新的啟動圖。
 */
import { mkdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { BRAND_NAME, BrandMark } from "../src/components/brand";
import { SPLASH_LOGO_HEIGHT } from "../src/components/splash";
import { THEME_COLORS } from "../src/components/theme-script";
import { SPLASH_DEVICES, splashFile, type SplashTheme } from "../src/lib/splash-devices";

// 與 src/app/globals.css 的 --foreground／--muted-foreground 相同
const TEXT: Record<SplashTheme, { fg: string; muted: string }> = {
  light: { fg: "#000000", muted: "#999999" },
  dark: { fg: "#f3f5f7", muted: "#777777" },
};

const mark = renderToStaticMarkup(<BrandMark height={SPLASH_LOGO_HEIGHT} />);

function html(theme: SplashTheme, bottom: number) {
  // 與 globals.css 的 .splash、.splash-from 相同的排版；iPhone 上字型是系統字（SF），這裡用最接近的 Inter
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;background:${THEME_COLORS[theme]};color:${TEXT[theme].fg};}
    body{display:flex;align-items:center;justify-content:center;font-family:-apple-system,Inter,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased;}
    .from{position:absolute;bottom:${40 + bottom}px;left:0;right:0;text-align:center;font-size:12px;line-height:16px;letter-spacing:0.04em;color:${TEXT[theme].muted};}
  </style></head><body>${mark}<div class="from">${BRAND_NAME}</div></body></html>`;
}

async function main() {
  mkdirSync("public/splash", { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
  for (const d of SPLASH_DEVICES) {
    const ctx = await browser.newContext({ viewport: { width: d.w, height: d.h }, deviceScaleFactor: d.dpr });
    const page = await ctx.newPage();
    for (const theme of ["light", "dark"] as const) {
      await page.setContent(html(theme, d.bottom));
      await page.evaluate(() => document.fonts.ready);
      const file = `public${splashFile(d, theme)}`;
      await page.screenshot({ path: file });
      console.log(file);
    }
    await ctx.close();
  }
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
