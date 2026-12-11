/** 品牌標誌：圓形「S」＋文字。開場動畫與登入頁共用。 */
export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="shrink-0">
      <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeWidth="3.2" />
      <path
        d="M25.5 13.6c-1.3-1.5-3.2-2.3-5.4-2.3-3.3 0-5.6 1.8-5.6 4.4 0 2.6 2.1 3.6 5.4 4.3 3.4.7 5.9 1.8 5.9 4.8 0 2.8-2.5 4.8-6 4.8-2.6 0-4.8-1-6.2-2.8"
        fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round"
      />
    </svg>
  );
}
