/**
 * 登入相關頁面：電腦版左側黑色品牌區＋右側表單；手機版只顯示表單。
 * 品牌區只放文字與細線，不用漸層、插圖或發光效果（DESIGN_SYSTEM 禁止清單）。
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] bg-surface">
      <aside className="hidden lg:flex flex-col justify-between bg-[#0a0a0a] text-white px-14 py-12 relative overflow-hidden">
        {/* 背景：極淡的細格線，帶出「系統、秩序」的感覺 */}
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.07]"
          style={{ backgroundImage: "linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)", backgroundSize: "56px 56px" }}
        />
        <div className="relative flex items-center gap-2.5">
          <span className="size-7 rounded-[5px] bg-white text-[#0a0a0a] flex items-center justify-center text-[12px] font-bold tracking-tight">S</span>
          <span className="text-[13px] font-medium tracking-[0.08em]">SMART BUSINESS OS</span>
        </div>
        <div className="relative flex flex-col gap-8 max-w-[440px]">
          <p className="m-0 text-[30px] leading-[1.35] font-semibold tracking-[-0.02em]">
            把預約、報價、收款和客服<br />放進同一套系統。
          </p>
          <ul className="m-0 p-0 list-none flex flex-col border-t border-white/15">
            {[
              ["增加營收", "客人隨時能預約、詢價，不漏接訂單"],
              ["節省時間", "LINE 匯款自動對帳，不用一筆一筆核對"],
              ["降低成本", "需要什麼功能就開通什麼，不必整套重做"],
            ].map(([t, d]) => (
              <li key={t} className="flex gap-6 py-3.5 border-b border-white/15 text-[14px]">
                <span className="w-16 shrink-0 font-medium">{t}</span>
                <span className="text-white/60">{d}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative m-0 text-[12px] text-white/40">© {new Date().getFullYear()} Smart Business OS</p>
      </aside>
      <main className="min-h-dvh flex flex-col items-center px-5 pt-[12vh] lg:pt-0 lg:justify-center pb-10">
        <div className="w-full max-w-[380px] flex flex-col gap-6">
          <div className="flex items-center gap-2.5 lg:hidden">
            <span className="size-7 rounded-[5px] bg-foreground text-white flex items-center justify-center text-[12px] font-bold">S</span>
            <span className="text-[12px] font-medium tracking-[0.08em] text-subtle-foreground">SMART BUSINESS OS</span>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
