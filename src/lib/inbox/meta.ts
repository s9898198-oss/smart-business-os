/**
 * Meta 粉專對話（只讀）。寫法參考均祐企業 meta.py 實際在用的呼叫：
 *   GET me                → 粉專 id、IG 商業帳號 id（判斷訊息是我方還是客人）
 *   GET me/conversations  → platform=messenger／instagram，依更新時間由新到舊翻頁，遇到比水位舊的就停
 * 這個檔案沒有任何送出訊息的函式：BOS 這一版不代回、不追訪。
 */
import type { InboxThread } from "./store";

export type MetaFetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export class MetaError extends Error {}

const GRAPH = "https://graph.facebook.com";
const PLATFORMS = [["facebook", "messenger"], ["instagram", "instagram"]] as const;
const IG_FOLDERS = [null, "other"] as const;   // IG 的「一般」資料夾要另外問
const PAGE_SIZE = 50, MSG_SIZE = 25, MAX_PAGES = 40;

async function get(fetcher: MetaFetch, token: string, version: string, path: string, params: Record<string, string>) {
  const q = new URLSearchParams({ ...params, access_token: token });
  const res = await fetcher(`${GRAPH}/${version}/${path}?${q}`);
  const body = (await res.json()) as { error?: { message?: string; code?: number } } & Record<string, unknown>;
  if (!res.ok || body.error) throw new MetaError(`Meta 回覆：${body.error?.message ?? res.status}`);
  return body;
}

type Conv = { id: string; updated_time?: string; participants?: { data?: { id: string; name?: string; username?: string }[] }; messages?: { data?: { id: string; message?: string; created_time?: string; from?: { id?: string } }[] } };

export async function readMeta(token: string, opts: { since?: Record<string, string | null>; version?: string; fetcher?: MetaFetch; platforms?: ("facebook" | "instagram")[]; instagramRecheckFrom?: number } = {}): Promise<{ threads: InboxThread[]; capped: string[]; errors: string[]; notes: string[] }> {
  const fetcher = opts.fetcher ?? (fetch as unknown as MetaFetch);
  const version = opts.version ?? process.env.META_API_VERSION ?? "v26.0";
  const me = await get(fetcher, token, version, "me", { fields: "id,name,instagram_business_account{id,username}" });
  const mine = new Set([String(me.id), String(((me.instagram_business_account ?? {}) as { id?: string }).id ?? "")].filter(Boolean));
  const threads: InboxThread[] = [];
  const capped: string[] = [], errors: string[] = [], notes: string[] = [];

  for (const [platform, param] of PLATFORMS) {
    if (opts.platforms && !opts.platforms.includes(platform)) continue;   // 暫停同步的平台：不打它的 API
    const watermark = opts.since?.[platform] ? new Date(opts.since[platform]!).getTime() - 10 * 60_000 : null;
    const recheckFrom = platform === "instagram" ? opts.instagramRecheckFrom : undefined;
    // 初次同步與離線較久的商家保留原有範圍。手動補抓只會把 IG 的起點提早。
    const since = watermark !== null && recheckFrom !== undefined ? Math.min(watermark, recheckFrom) : watermark;
    const seen = new Set<string>();
    const manualIg = recheckFrom !== undefined;
    const folders = manualIg ? [...IG_FOLDERS, "inbox", "page_done"] : platform === "instagram" ? IG_FOLDERS : [null];
    const windowIds = new Set<string>();
    const missingParty = new Set<string>(), unconfirmedAccount = new Set<string>();
    const folderCounts: string[] = [];
    for (const folder of folders) {
      const compact = folder === "inbox";
      const fields = `id,updated_time,participants,messages.limit(${MSG_SIZE}){id,from,message,created_time}`;
      let after: string | undefined;
      let pages = 0;
      let received = 0;
      try {
        for (; pages < MAX_PAGES; pages++) {
          const params: Record<string, string> = { platform: param, limit: compact ? "5" : String(PAGE_SIZE), fields: compact ? "id,updated_time" : fields };
          if (folder) params.folder = folder;
          if (after) params.after = after;
          const page = await get(fetcher, token, version, "me/conversations", params);
          const conversations = (page.data ?? []) as Conv[];
          received += conversations.length;
          let outsideWindow = 0;
          for (let c of conversations) {
            if (since !== null && c.updated_time && new Date(c.updated_time).getTime() < since) {
              outsideWindow++;
              if (recheckFrom === undefined) break;
              continue;
            }
            if (manualIg) windowIds.add(c.id);
            if (seen.has(c.id)) continue;
            // 收件匣一次展開多串訊息可能被 Meta 拒絕，只展開尚未讀過、在範圍內的一串。
            if (compact) {
              const detail = await get(fetcher, token, version, encodeURIComponent(c.id), { fields });
              if (detail.id !== c.id) throw new MetaError("收件匣對話明細不完整");
              c = detail as Conv;
            }
            if (compact || folder === "page_done") {
              const igId = (me.instagram_business_account as { id?: string } | undefined)?.id;
              if (!igId || !c.participants?.data?.some(p => p.id === igId)) {
                unconfirmedAccount.add(c.id);
                continue;
              }
            }
            const other = (c.participants?.data ?? []).find((p) => !mine.has(String(p.id)));
            if (!other?.id) {
              if (manualIg) missingParty.add(c.id);
              continue;
            }
            seen.add(c.id);
            missingParty.delete(c.id);
            unconfirmedAccount.delete(c.id);
            threads.push({
              platform, contactExternalId: String(other.id), contactName: other.name ?? other.username ?? "", conversationId: c.id,
              messages: (c.messages?.data ?? []).filter((m) => m.id && m.created_time).map((m) => ({
                externalId: m.id, direction: mine.has(String(m.from?.id ?? "")) ? "out" : "in", body: m.message ?? "", sentAt: m.created_time!,
              })),
            });
          }
          const paging = page.paging as { cursors?: { after?: string }; next?: string } | undefined;
          after = paging?.cursors?.after;
          const stop = outsideWindow > 0 && (recheckFrom === undefined || outsideWindow === conversations.length);
          if (stop || !after || !paging?.next) break;
        }
        if (pages >= MAX_PAGES) capped.push(platform);
        if (manualIg) folderCounts.push(`${folder ?? "預設"} ${received}`);
      } catch (e) {
        if (manualIg) folderCounts.push(`${folder ?? "預設"} ${received}（未讀完）`);
        const msg = `${platform === "facebook" ? "FB" : "IG"}${folder ? `「${folder}」資料夾` : ""}：${e instanceof Error ? e.message : String(e)}`;
        // 跟均祐企業一樣：額外資料夾（IG 的 other）查不到只記下來，不讓整個平台算失敗
        (folder ? notes : errors).push(msg);
      }
    }
    if (manualIg) {
      const { username } = (me.instagram_business_account ?? {}) as { username?: string };
      const source = username && /^[A-Za-z0-9._]{1,30}$/.test(username) ? `@${username}` : "帳號名稱未提供";
      notes.push(`IG 補抓來源 ${source}。各資料夾回傳筆數（可重複）：${folderCounts.join("、")}。範圍內共 ${windowIds.size} 串，缺少對方資料而略過 ${missingParty.size} 串，無法確認所屬 IG 帳號 ${unconfirmedAccount.size} 串`);
    }
  }
  return { threads, capped, errors, notes };
}
