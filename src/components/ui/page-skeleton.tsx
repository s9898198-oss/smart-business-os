/** 換頁時立即顯示的骨架畫面：點下去馬上有反應，資料到了再換成真正內容 */
export function PageSkeleton() {
  return (
    <div className="flex flex-col gap-6 animate-pulse" aria-busy="true" aria-label="載入中">
      <div className="flex flex-col gap-2 px-5 md:px-0">
        <div className="h-3 w-24 rounded-[6px] bg-border" />
        <div className="h-6 w-40 rounded-[6px] bg-border" />
      </div>
      <div className="bg-surface border-y md:border border-border">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-2 px-5 py-4 border-b border-border last:border-b-0">
            <div className="h-4 w-1/3 rounded-[6px] bg-border" />
            <div className="h-3 w-2/3 rounded-[6px] bg-border/70" />
          </div>
        ))}
      </div>
    </div>
  );
}
