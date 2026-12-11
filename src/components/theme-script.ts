/**
 * 深色／淺色的共用設定（伺服器、瀏覽器都能用，所以不放在 "use client" 的檔案裡）。
 */
export const THEME_KEY = "sbos-theme";

/** 手機最上方狀態列（theme-color）要跟著換的顏色，和 globals.css 的 --background 相同 */
export const THEME_COLORS = { light: "#fafafa", dark: "#0a0a0a" } as const;

/**
 * 放在 <head>：畫面出現前就套用，避免閃一下白畫面。
 * 手動選過深色／淺色時，另外在 <head> 最前面放一個 <meta name="theme-color">，讓手機最上方狀態列跟著變色；
 * 瀏覽器會用最前面那一個，所以系統是淺色、畫面選深色時，狀態列也會是深色。
 * 不去改 Next.js 自己產生的 meta，避免 React 對不上又多插一個。
 */
export const themeScript = `(function(){var d=document.documentElement,h=document.head;try{var m=localStorage.getItem('${THEME_KEY}');if(m==='light'||m==='dark')d.setAttribute('data-theme',m);}catch(x){}
var e=document.createElement('meta');e.setAttribute('name','theme-color');
function p(){var t=d.getAttribute('data-theme');if(t==='light'||t==='dark'){e.setAttribute('content',t==='dark'?'${THEME_COLORS.dark}':'${THEME_COLORS.light}');if(h.firstChild!==e)h.insertBefore(e,h.firstChild);}else if(e.parentNode){e.parentNode.removeChild(e);}}
p();try{new MutationObserver(p).observe(d,{attributes:true,attributeFilter:['data-theme']});}catch(x){}})();`;
