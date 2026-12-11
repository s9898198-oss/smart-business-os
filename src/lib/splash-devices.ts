/**
 * iPhone「加入主畫面」後打開時的啟動圖（apple-touch-startup-image）。
 * iPhone 不會用網站的 manifest 產生啟動畫面，每種螢幕尺寸都要一張剛好大小的圖，否則開啟瞬間會先白一下。
 * 圖檔由 npm run splash:images 產生到 public/splash，內容跟網頁開場動畫的第一格一模一樣。
 *
 * w × h：螢幕的 CSS 尺寸（直立）；dpr：像素倍率；bottom：底部安全區高度（有 Home 橫條的機型是 34）
 */
export const SPLASH_DEVICES = [
  { w: 440, h: 956, dpr: 3, bottom: 34 }, // 16 Pro Max、17 Pro Max
  { w: 430, h: 932, dpr: 3, bottom: 34 }, // 14 Pro Max、15 Plus／Pro Max、16 Plus
  { w: 428, h: 926, dpr: 3, bottom: 34 }, // 12／13 Pro Max、14 Plus
  { w: 420, h: 912, dpr: 3, bottom: 34 }, // iPhone Air
  { w: 414, h: 896, dpr: 3, bottom: 34 }, // XS Max、11 Pro Max
  { w: 414, h: 896, dpr: 2, bottom: 34 }, // XR、11
  { w: 402, h: 874, dpr: 3, bottom: 34 }, // 16 Pro、17、17 Pro
  { w: 393, h: 852, dpr: 3, bottom: 34 }, // 14 Pro、15、15 Pro、16
  { w: 390, h: 844, dpr: 3, bottom: 34 }, // 12、13、14、16e
  { w: 375, h: 812, dpr: 3, bottom: 34 }, // X、XS、11 Pro、12 mini、13 mini
  { w: 414, h: 736, dpr: 3, bottom: 0 }, // 6s／7／8 Plus
  { w: 375, h: 667, dpr: 2, bottom: 0 }, // 6s／7／8、SE 第 2、3 代
  { w: 320, h: 568, dpr: 2, bottom: 0 }, // SE 第 1 代
] as const;

export type SplashTheme = "light" | "dark";

export const splashFile = (d: (typeof SPLASH_DEVICES)[number], theme: SplashTheme) => `/splash/${d.w}x${d.h}@${d.dpr}x-${theme}.png`;

/** 給 Next.js metadata 用：依機型尺寸和系統深淺色挑一張 */
export const SPLASH_IMAGES = SPLASH_DEVICES.flatMap((d) =>
  (["light", "dark"] as const).map((theme) => ({
    url: splashFile(d, theme),
    media: `screen and (device-width: ${d.w}px) and (device-height: ${d.h}px) and (-webkit-device-pixel-ratio: ${d.dpr}) and (orientation: portrait) and (prefers-color-scheme: ${theme})`,
  })),
);
