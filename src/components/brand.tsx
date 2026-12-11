/**
 * 品牌標誌：六角形裡一條摺起來的立體「S」（業主 2026-12-12 選定的風格）。
 * 六角形用文字顏色（淺色模式是黑、深色模式是白），S 用背景色，摺面用半透明做出深淺，兩種模式都清楚。
 * 開場動畫與登入頁共用；手機桌面圖示（src/app/apple-icon.png、public/icons/）是同一個圖形。
 */
export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="shrink-0">
      <path d="M50 4 L89.8 27 L89.8 73 L50 96 L10.2 73 L10.2 27Z" fill="currentColor" />
      <path d="M71.9 26.7 L50 14.1 L50 29.1 L65.4 38Z" fill="var(--background)" />
      <path d="M50 14.1 L24.9 28.6 L37.9 36.1 L50 29.1Z" fill="var(--background)" fillOpacity={0.72} />
      <path d="M24.9 28.6 L24.9 43 L37.9 35.5 L37.9 36.1Z" fill="var(--background)" fillOpacity={0.5} />
      <path d="M24.9 43 L62.1 64.5 L75.1 57 L37.9 35.5Z" fill="var(--background)" />
      <path d="M62.1 64.5 L62.1 63.9 L75.1 71.4 L75.1 57Z" fill="var(--background)" fillOpacity={0.5} />
      <path d="M62.1 63.9 L50 70.9 L50 85.9 L75.1 71.4Z" fill="var(--background)" fillOpacity={0.72} />
      <path d="M50 70.9 L34.6 62 L28.1 73.3 L50 85.9Z" fill="var(--background)" />
    </svg>
  );
}
