import { BRAND_NAME, BrandMark } from "@/components/brand";

/**
 * 開場動畫（參考 Threads）：置中「BOS」字標，停一下後字母從右到左一個一個消失（S → O → B），再淡入主畫面。
 * - 每次打開網站（同一個分頁工作階段）只播一次，換頁不會再播。
 * - 系統設定「減少動態效果」時不播。
 * - 純 CSS 動畫＋一小段內嵌腳本決定要不要播，不等 JavaScript 載入，不會閃一下。
 * - 點一下可以直接略過。
 */
const TOTAL_MS = 1900;

// 在畫面出現前執行：決定這次要不要播放
const decide = `(function(){try{var d=document.documentElement;if(sessionStorage.getItem('sbos-splash')||matchMedia('(prefers-reduced-motion: reduce)').matches)return;sessionStorage.setItem('sbos-splash','1');d.setAttribute('data-splash','');var end=function(){d.removeAttribute('data-splash')};setTimeout(end,${TOTAL_MS});addEventListener('pointerdown',end,{once:true});}catch(e){}})();`;

export function SplashScript() {
  return <script dangerouslySetInnerHTML={{ __html: decide }} />;
}

export function Splash() {
  return (
    <div className="splash" aria-hidden="true">
      <div className="splash-logo">
        <span className="splash-word">
          <BrandMark
            height={46}
            letterClassName="splash-letter"
            // 從右邊開始消失：越右邊的字母越早消失
            letterStyle={(i) => ({ animationDelay: `${780 + (2 - i) * 80}ms` })}
          />
        </span>
      </div>
      <div className="splash-from">
        <span>{BRAND_NAME}</span>
      </div>
    </div>
  );
}
