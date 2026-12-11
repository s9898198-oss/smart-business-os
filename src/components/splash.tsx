import { BrandMark } from "@/components/brand";

/**
 * 開場動畫（參考 Threads）：置中標誌＋文字，停一下後文字從右到左一個字一個字消失，再淡入主畫面。
 * - 每次打開網站（同一個分頁工作階段）只播一次，換頁不會再播。
 * - 系統設定「減少動態效果」時不播。
 * - 純 CSS 動畫＋一小段內嵌腳本決定要不要播，不等 JavaScript 載入，不會閃一下。
 * - 點一下可以直接略過。
 */
const WORD = "Smart Business OS";
const TOTAL_MS = 1900;

// 在畫面出現前執行：決定這次要不要播放
const decide = `(function(){try{var d=document.documentElement;if(sessionStorage.getItem('sbos-splash')||matchMedia('(prefers-reduced-motion: reduce)').matches)return;sessionStorage.setItem('sbos-splash','1');d.setAttribute('data-splash','');var end=function(){d.removeAttribute('data-splash')};setTimeout(end,${TOTAL_MS});addEventListener('pointerdown',end,{once:true});}catch(e){}})();`;

export function SplashScript() {
  return <script dangerouslySetInnerHTML={{ __html: decide }} />;
}

export function Splash() {
  const letters = [...WORD];
  return (
    <div className="splash" aria-hidden="true">
      <div className="splash-logo">
        <span className="splash-mark"><BrandMark size={44} /></span>
        <span className="splash-word">
          {letters.map((ch, i) => (
            // 從右邊開始消失：越右邊的字越早消失
            <span
              key={i}
              // 最後的「OS」用淡一點的灰色，和品牌標誌一致
              className={i >= letters.length - 2 ? "text-muted-foreground" : undefined}
              style={{ animationDelay: `${780 + (letters.length - 1 - i) * 28}ms` }}
            >
              {ch === " " ? " " : ch}
            </span>
          ))}
        </span>
      </div>
      <div className="splash-from">
        <span>企業智慧經營整合平台</span>
      </div>
    </div>
  );
}
