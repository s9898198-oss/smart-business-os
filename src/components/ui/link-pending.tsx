"use client";
import { useLinkStatus } from "next/link";

/** 放在 <Link> 裡面：按下去到換頁之前，整顆連結變淡（樣式在 globals.css），讓人知道已經按到了。 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span data-link-pending="" hidden /> : null;
}
