"use client";
import Avatar, { type AvatarSize } from "@/components/smoothui/avatar";

/** 從 Email 取一個代表字：s9898198@... → S；「系統」等非 Email 取第一個字 */
export function initialOf(nameOrEmail: string) {
  const s = nameOrEmail.trim();
  return (s.match(/[A-Za-z0-9一-鿿]/)?.[0] ?? "?").toUpperCase();
}

/** 使用者頭像（Smooth UI Avatar）：有照片網址就顯示照片，沒有就顯示代表字 */
export function UserAvatar({ email, src, size = "md" }: { email: string; src?: string | null; size?: AvatarSize }) {
  return (
    <Avatar
      size={size}
      src={src ?? undefined}
      alt={email}
      fallback={<span className="text-subtle-foreground">{initialOf(email)}</span>}
    />
  );
}
