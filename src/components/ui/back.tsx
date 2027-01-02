"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft } from "lucide-react";
import { useT } from "@/components/lang";

/**
 * 返回鍵＋「剛剛點的是哪一個」（業主 12/13：點進去後要有返回鍵，不要一直從左邊選單按回去；回來後要找得到剛剛點的東西）。
 *
 * 做法：這個分頁裡走過的網址記在 sessionStorage（最多 40 筆，每筆記下當時頁面的大標題）。
 * - 返回鍵：回到「上一個不同頁面」，按鈕上寫那一頁的名字；直接開網址、沒有上一頁時，回到這一頁的上一層（fallback）。
 * - 回到上一頁時（返回鍵或瀏覽器／手機的上一頁），把剛剛點進去的那一列捲到畫面中間、淡淡亮一下。
 */
type Entry = { url: string; title?: string };
const KEY = "bos-nav-trail";

function read(): Entry[] {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as Entry[]; } catch { return []; }
}
const listeners = new Set<() => void>();
function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function write(list: Entry[]) {
  try { sessionStorage.setItem(KEY, JSON.stringify(list.slice(-40))); } catch { /* 無痕模式寫不進去就算了 */ }
  listeners.forEach((fn) => fn());
}
const pathOf = (url: string) => url.split(/[?#]/)[0];
function currentTitle() {
  return document.querySelector("main h1")?.textContent?.trim() || undefined;
}
/** 頁面大標題換上後（不是骨架）記到目前這一筆 */
function stampTitle(url: string) {
  const t = currentTitle();
  if (!t) return;
  const list = read();
  const last = list[list.length - 1];
  if (last && last.url === url && last.title !== t) { last.title = t; write(list); }
}

/** 放在外框（Shell）裡一次：記錄走過的頁面、回上一頁時標出剛剛點的那一列。 */
export function NavTrail() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const url = pathname + (search ? `?${search}` : "");
    const list = read();
    const last = list[list.length - 1];
    let left: string | null = null;
    if (!last || last.url !== url) {
      // 這個網址前面走過（而且不是同一頁換篩選）→ 視為「回上一頁」：把後面的砍掉，記住剛剛離開的是哪一頁
      const i = list.map((e) => e.url).lastIndexOf(url);
      if (i >= 0 && last && pathOf(last.url) !== pathname) {
        left = last.url;
        write(list.slice(0, i + 1));
      } else {
        // 新增表單存好後帶 ?created= 進來：表單那一筆拿掉，按返回直接回到填表之前的頁面，不會回到空白表單（網址也是用取代的，兩邊一致）
        const fromForm = /(^|&)created=/.test(search) && !!last && pathOf(last.url).endsWith("/new");
        write([...(fromForm ? list.slice(0, -1) : list), { url }]);
      }
    }
    // 大標題可能晚一點才出現（先顯示骨架），多試幾次
    const timers = [150, 600, 1500].map((ms) => window.setTimeout(() => stampTitle(url), ms));
    if (left) recall(left);
    return () => timers.forEach(clearTimeout);
  }, [pathname, search]);

  // 點任何連結之前，先把這一頁的大標題記好（返回鍵上要顯示）
  useEffect(() => {
    const onClick = () => {
      const url = location.pathname + location.search;
      stampTitle(url);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}

/** 在畫面上找回剛剛點進去的那一列：捲到中間、亮一下 */
function recall(leftUrl: string) {
  const target = pathOf(leftUrl);
  let tries = 0;
  const find = () => {
    const main = document.querySelector("main");
    if (!main || main.querySelector('[aria-busy="true"]')) return null;
    const links = Array.from(main.querySelectorAll<HTMLAnchorElement>("a[href]")).filter((a) => !a.closest("[data-back]"));
    // 先找網址完全一樣的（例：經營數字的「營業額」那一格），找不到再找同一頁的連結（例：案件列表的那一列）
    const hit = links.find((a) => a.getAttribute("href") === leftUrl)
      ?? links.find((a) => pathOf(a.getAttribute("href") ?? "") === target);
    return hit ?? null;
  };
  const tick = () => {
    const a = find();
    if (!a) { if (++tries < 25) window.setTimeout(tick, 120); return; }
    const row = (a.closest("li, tr, [data-row]") as HTMLElement | null) ?? a;
    const r = row.getBoundingClientRect();
    if (r.top < 64 || r.bottom > window.innerHeight - 80) row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.removeAttribute("data-recall");
    void row.offsetWidth; // 重新觸發動畫
    // 整列：淡灰底＋左邊直線；單獨的小按鈕：外面一圈框（直線和灰底在白色按鈕上看不出來）
    const small = row === a && row.offsetWidth < (document.querySelector("main")?.clientWidth ?? 0) * 0.7;
    row.setAttribute("data-recall", small ? "ring" : "");
    window.setTimeout(() => row.removeAttribute("data-recall"), 2600);
  };
  window.setTimeout(tick, 60);
}

/**
 * 標題旁的返回鍵被蓋住或滑出畫面一半以上 → 浮出返回鍵。
 * 手機以最上面那條商家名稱列（data-topbar，含瀏海高度）的下緣為準；電腦沒有那條列，以畫面頂端往下 64px 為準。
 */
export function shouldFloat(el: Element): boolean {
  const bar = document.querySelector("[data-topbar]");
  const barRect = bar?.getBoundingClientRect();
  const cover = barRect && barRect.height > 0 ? barRect.bottom : 64;
  const r = el.getBoundingClientRect();
  if (r.height === 0) return false; // 還沒排版或被藏起來
  return r.top + r.height / 2 < cover;
}

/**
 * 返回鍵：每個子頁面標題上方都有。手機、電腦都一樣的位置，拇指點得到（44px 高）。
 * fallback：沒有上一頁時要回去的地方（這一頁的上一層），以及它的名字。
 */
export function BackLink({ href, label }: { href: string; label: string }) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  // 伺服器上沒有走過的紀錄 → 先顯示上一層；瀏覽器上換成真正的上一頁
  const raw = useSyncExternalStore(subscribe, () => sessionStorage.getItem(KEY), () => null);
  const prev = useMemo(() => {
    if (!raw) return null;
    let list: Entry[] = [];
    try { list = JSON.parse(raw) as Entry[]; } catch { return null; }
    for (let i = list.length - 1; i >= 0; i--) if (pathOf(list[i].url) !== pathname) return list[i];
    return null;
  }, [raw, pathname]);

  const to = prev?.url ?? href;
  const name = prev ? (prev.title ?? t("上一頁")) : label;
  // 往下滑、標題旁的返回鍵看不到時，左上角浮出同一個返回鍵（長頁面也一鍵回去）
  // 手機（業主 12/14：浮動返回鍵會遮住文字）：縮成圓形小按鈕，放進最上面那條商家名稱列（蓋在商家標誌上），不再蓋到頁面內容
  // 業主 12/15：手機慢慢往下滑時返回鍵會消失（快滑正常）。原因：以前只在標題旁返回鍵「剛離開畫面」那一刻判斷一次，
  // 慢慢滑時那一刻它還沒完全滑出頂端，判斷成不用浮出，之後就不會再判斷。現在每一次捲動都重新看位置。
  const ref = useRef<HTMLAnchorElement>(null);
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setFloating(shouldFloat(el));
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(check); };
    check();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    // 版面變動（圖片、資料晚一點載入）沒有捲動也要重新看
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(schedule, { threshold: [0, 0.5, 1] });
    io?.observe(el);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      io?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  const onClick = (e: React.MouseEvent) => {
    if (!prev || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    // 上一筆就是要回去的頁：用瀏覽器的上一頁（保留原本的篩選和捲動位置）；中間有同一頁換篩選的紀錄就直接開那一頁（網址裡帶著篩選）
    const list = read();
    const idx = list.map((x) => x.url).lastIndexOf(prev.url);
    if (idx === list.length - 2 && window.history.length > 1) router.back();
    else router.push(prev.url);
  };
  const text = t("返回{name}", { name });
  return (
    <>
      <Link
        ref={ref}
        href={to}
        data-back=""
        onClick={onClick}
        className="self-start -ml-2 inline-flex items-center gap-1 min-h-11 md:min-h-9 py-1 pl-1.5 pr-3.5 rounded-[18px] text-[15px] md:text-[14px] text-foreground hover:bg-hover active:bg-hover focus-ring state-transition max-w-full"
        aria-label={text}
      >
        <ChevronLeft size={20} strokeWidth={2} className="shrink-0" aria-hidden="true" />
        <span className="line-clamp-2">{text}</span>
      </Link>
      <Link
        href={to}
        data-back=""
        onClick={onClick}
        tabIndex={floating ? 0 : -1}
        aria-hidden={!floating}
        className={`fixed z-20 left-2 md:left-[272px] top-[calc(env(safe-area-inset-top)+4px)] md:top-4 inline-flex items-center justify-center md:justify-start gap-1 size-11 md:size-auto md:h-10 md:pl-2 md:pr-4 md:max-w-[420px] rounded-full bg-surface border border-border shadow-[0_6px_24px_-8px_rgba(0,0,0,0.25)] md:bg-surface/90 md:backdrop-blur-xl text-[14px] font-medium text-foreground focus-ring transition-[opacity,transform] duration-200 ${floating ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2 pointer-events-none"}`}
        aria-label={text}
      >
        <ChevronLeft size={20} strokeWidth={2} className="shrink-0" aria-hidden="true" />
        <span className="hidden md:inline truncate">{text}</span>
      </Link>
    </>
  );
}
