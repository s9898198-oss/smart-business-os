/** 只允許站內相對路徑，避免登入後被導向外部網站。 */
export function safeNext(next: string | null | undefined, fallback = "/select"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return fallback;
  return next;
}
