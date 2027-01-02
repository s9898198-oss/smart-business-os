"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/lang";
import { createBrowserSupabase, passkeyErrorText, usePasskeySupport } from "@/lib/supabase/browser";
import { afterPasskeyLogin } from "@/app/(auth)/actions";

/** 登入頁的「用 Face ID／指紋登入」按鈕。要先在「帳號安全」新增過這台裝置才能用。 */
export function PasskeyLogin({ next }: { next: string }) {
  const t = useT();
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
      setError(passkeyErrorText(e, "login"));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3 text-[13px] text-muted-foreground">
        <span className="h-px flex-1 bg-border" />{t("或")}<span className="h-px flex-1 bg-border" />
      </div>
      <Button type="button" kind="secondary" className="w-full" loading={busy} onClick={signIn}>
        {t("用 Face ID／指紋登入")}
      </Button>
      {error ? (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" onClick={() => setError(null)}>
          <div className="flex w-full max-w-[340px] flex-col gap-4 rounded-[16px] border border-border bg-surface p-5 text-foreground" onClick={(e) => e.stopPropagation()}>
            <p className="m-0 text-[16px] leading-relaxed">{t(error)}</p>
            <Button type="button" kind="primary" className="w-full" onClick={() => setError(null)}>{t("知道了")}</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
