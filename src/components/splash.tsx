import type { CSSProperties } from "react";
import { BRAND_NAME, BrandMark } from "@/components/brand";

/**
 * 開場動畫（參考 Threads 的開啟畫面）：
 * 1. 一打開就是置中的「BOS」字標＋底部小字，和 iPhone 啟動圖（public/splash）一模一樣，所以看起來是同一個畫面接下去，不會閃。
 * 2. 停一下後，字母從右到左一個一個被擦掉（S → O → B），最後的 B 收成一點消失。
 * 3. 主畫面馬上淡入。
 * - 每次打開網站（同一個分頁工作階段）只播一次，換頁不會再播。
 * - 系統設定「減少動態效果」時不播。
 * - 純 CSS 動畫＋一小段內嵌腳本決定要不要播，不等 JavaScript 載入。
 * - 點一下可以直接略過。
 */
export const SPLASH_LOGO_HEIGHT = 46;
const HOLD_MS = 650; // 字標靜止多久才開始擦
const STAGGER_MS = 90; // 每個字母相隔多久開始擦
const LAST_MS = 250; // 最後一個字母（B）擦掉＋收成一點要多久，與 globals.css 的 .splash-letter:first-child 相同
const OUT_MS = HOLD_MS + 2 * STAGGER_MS + LAST_MS - 20; // B 幾乎消失時，背景才開始淡出、露出主畫面
const TOTAL_MS = OUT_MS + 220;

// 在畫面出現前執行：決定這次要不要播放
const decide = `(function(){try{var d=document.documentElement;if(sessionStorage.getItem('sbos-splash')||matchMedia('(prefers-reduced-motion: reduce)').matches)return;sessionStorage.setItem('sbos-splash','1');d.setAttribute('data-splash','');var end=function(){d.removeAttribute('data-splash')};setTimeout(end,${TOTAL_MS});addEventListener('pointerdown',end,{once:true});}catch(e){}})();`;

export function SplashScript() {
  return <script dangerouslySetInnerHTML={{ __html: decide }} />;
}

export function Splash() {
  return (
    <div className="splash" aria-hidden="true" style={{ "--splash-hold": `${HOLD_MS}ms`, "--splash-out": `${OUT_MS}ms` } as CSSProperties}>
      <BrandMark
        height={SPLASH_LOGO_HEIGHT}
        letterClassName="splash-letter"
        // 從右邊開始擦：越右邊的字母越早消失
        letterStyle={(i) => ({ animationDelay: `${HOLD_MS + (2 - i) * STAGGER_MS}ms` })}
      />
      <div className="splash-from">{BRAND_NAME}</div>
    </div>
  );
}
