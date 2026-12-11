"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { createBrowserSupabase, passkeyErrorText, usePasskeySupport } from "@/lib/supabase/browser";
import { afterPasskeyLogin } from "@/app/(auth)/actions";

/** 登入頁的「用 Face ID／指紋登入」按鈕。要先在「帳號安全」新增過這台裝置才能用。 */
export function PasskeyLogin({ next }: { next: string }) {
  const supported = usePasskeySupport();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!supported) return null;

  async function signIn() {
    setBusy(true);
    setError(null);
    try {
      const { error: err } = await createBrowserSupabase().auth.signInWithPasskey();
      if (err) throw err;
      const dest = await afterPasskeyLogin(next);
      window.location.assign(dest);
    } catch (e) {
      setError(passkeyErrorText(e));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground">
        <span className="h-px flex-1 bg-border" />或<span className="h-px flex-1 bg-border" />
      </div>
      <Button type="button" kind="secondary" className="w-full" loading={busy} onClick={signIn}>
        用 Face ID／指紋登入
      </Button>
      <p className="m-0 text-[13px] text-muted-foreground">第一次要先用密碼登入，到「帳號安全」新增這台裝置。</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
    </div>
  );
}
