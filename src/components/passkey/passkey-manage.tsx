"use client";
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { createBrowserSupabase, passkeyErrorText, usePasskeySupport } from "@/lib/supabase/browser";
import { passkeyAdded, removePasskey } from "@/app/(auth)/actions";

/** 「帳號安全」頁：把這台裝置加入 Face ID／指紋登入。 */
export function AddPasskeyButton() {
  const router = useRouter();
  const supported = usePasskeySupport();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  if (supported === false) return <Notice kind="warn">這個瀏覽器不支援 Face ID／指紋登入。iPhone 請用 Safari 打開，電腦請用最新版 Chrome、Safari 或 Edge。</Notice>;

  async function add() {
    setBusy(true);
    setMsg(null);
    try {
      const { error } = await createBrowserSupabase().auth.registerPasskey();
      if (error) throw error;
      await passkeyAdded();
      setMsg({ kind: "ok", text: "已新增。下次在登入頁按「用 Face ID／指紋登入」就能登入。" });
      router.refresh();
    } catch (e) {
      setMsg({ kind: "error", text: passkeyErrorText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Button type="button" kind="primary" loading={busy} onClick={add} disabled={supported === null}>
        新增這台裝置的 Face ID／指紋
      </Button>
      {msg ? <Notice kind={msg.kind}>{msg.text}</Notice> : null}
    </div>
  );
}

/** 移除一台已新增的裝置。 */
export function RemovePasskeyForm({ passkeyId, next }: { passkeyId: string; next: string }) {
  const [state, action] = useActionState(removePasskey, undefined);
  return (
    <form action={action} className="flex flex-col items-end gap-2">
      <input type="hidden" name="passkeyId" value={passkeyId} />
      <input type="hidden" name="next" value={next} />
      <SubmitButton kind="ghost" className="h-9 md:h-9 px-3 text-[14px]">移除</SubmitButton>
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
    </form>
  );
}
