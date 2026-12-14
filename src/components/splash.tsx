import type { CSSProperties } from "react";
import { BRAND_NAME, BrandMark } from "@/components/brand";

/**
 * 開場動畫（參考 Threads 的開啟畫面）：
 * 1. 一打開就是純黑（淺色是純白）底、中間略高的「BOS」字標＋底部小字，和 iPhone 啟動圖（public/splash）一模一樣，所以看起來是同一個畫面接下去，不會閃。
 * 2. 停一下後（從主畫面點開算起約 0.9 秒，跟 Threads 一樣），從 S 的右下角開始，字一個一個往左上斜著滾走（S → O → B），收在 B 的左上角。
 * 3. 主畫面馬上淡入。
 * - 每次打開網站（同一個分頁工作階段）只播一次，換頁不會再播。
 * - 系統設定「減少動態效果」時不播。
 * - 純 CSS 動畫＋一小段內嵌腳本決定要不要播，不等 JavaScript 載入。
 * - 點一下可以直接略過。
 */
export const SPLASH_LOGO_HEIGHT = 46;
export const SPLASH_LOGO_TOP = "46.3%"; // 字標中心的高度位置：比正中間略高，跟 Threads 一樣（量自 Threads 開啟畫面）
/** 開場畫面的顏色，與 globals.css 的 --splash-bg／--splash-fg／--muted-foreground 相同（產生啟動圖用） */
export const SPLASH_COLORS = {
  light: { bg: "#ffffff", fg: "#000000", muted: "#999999" },
  dark: { bg: "#000000", fg: "#ffffff", muted: "#777777" },
} as const;
const HOLD_MS = 650; // 字標靜止多久才開始滾（在瀏覽器分頁打開時）
const LAUNCH_TO_ROLL_MS = 900; // 從主畫面點開到字開始滾的時間，跟 Threads 一樣約 0.9 秒
const MIN_HOLD_MS = 150;
const STAGGER_MS = 115; // 每個字母相隔多久開始滾
const ROLL_MS = 230; // 每個字母滾走要多久
const SWEEP_MS = 2 * STAGGER_MS + ROLL_MS; // 斜線遮罩從 S 右下角掃到 B 左上角要多久（跟三個字母滾完同時結束）
const OUT_AFTER_MS = SWEEP_MS - 20; // 開始滾之後多久，背景開始淡出、露出主畫面（B 幾乎滾完時）
const TAIL_MS = OUT_AFTER_MS + 220; // 開始滾之後多久，整段結束

/**
 * 在畫面出現前執行：決定這次要不要播放、字標要停多久。
 * 從主畫面打開時，iPhone 在網頁載入期間已經顯示一模一樣的啟動圖，
 * 所以扣掉已經過的時間（performance.now()），讓「點開到字開始滾」固定約 0.9 秒，不會因為載入慢而拖長。
 */
const decide = `(function(){try{var d=document.documentElement;if(location.pathname.indexOf('/b/')===0)return;if(sessionStorage.getItem('sbos-splash')||matchMedia('(prefers-reduced-motion: reduce)').matches)return;sessionStorage.setItem('sbos-splash','1');var app=navigator.standalone||matchMedia('(display-mode: standalone)').matches;var hold=app?Math.round(Math.max(${MIN_HOLD_MS},Math.min(${HOLD_MS},${LAUNCH_TO_ROLL_MS}-performance.now()))):${HOLD_MS};d.style.setProperty('--splash-hold',hold+'ms');d.setAttribute('data-splash','');var end=function(){d.removeAttribute('data-splash')};setTimeout(end,hold+${TAIL_MS});addEventListener('pointerdown',end,{once:true});}catch(e){}})();`;

export function SplashScript() {
  return <script dangerouslySetInnerHTML={{ __html: decide }} />;
}

export function Splash() {
  return (
    <div className="splash" aria-hidden="true" style={{ "--splash-out": `calc(var(--splash-hold) + ${OUT_AFTER_MS}ms)` } as CSSProperties}>
      <div className="splash-mark" style={{ top: SPLASH_LOGO_TOP, animationDuration: `${SWEEP_MS}ms` }}>
        <BrandMark
          height={SPLASH_LOGO_HEIGHT}
          letterClassName="splash-letter"
          // 從右邊開始滾：越右邊的字母越早滾走；滾筒的軸在字母後方半個字高的地方
          letterStyle={(i) => ({
            animationDelay: `calc(var(--splash-hold) + ${(2 - i) * STAGGER_MS}ms)`,
            animationDuration: `${ROLL_MS}ms`,
            transformOrigin: `50% 50% -${SPLASH_LOGO_HEIGHT / 2}px`,
          })}
        />
      </div>
      <div className="splash-from">{BRAND_NAME}</div>
    </div>
  );
}
