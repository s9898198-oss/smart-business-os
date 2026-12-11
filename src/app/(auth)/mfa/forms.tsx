"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { startMfaEnroll, verifyMfa } from "../actions";
import { OTPFieldRoot, OTPFieldInput } from "@/components/smoothui/otp-field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

function CodeForm({ factorId, next, enrolling }: { factorId: string; next: string; enrolling: boolean }) {
  const [state, action] = useActionState(verifyMfa, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="factorId" value={factorId} />
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="enrolling" value={enrolling ? "1" : "0"} />
      {/* Smooth UI OTP Field：6 格分開顯示，可直接貼上；輸入滿 6 碼自動送出，少按一次按鈕 */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="code" className="text-[13px] font-medium text-foreground">6 位數驗證碼</label>
        <OTPFieldRoot id="code" name="code" length={6} validationType="numeric" inputMode="numeric" autoComplete="one-time-code" required autoSubmit className="gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <OTPFieldInput
              key={i}
              autoFocus={i === 0}
              aria-label={i === 0 ? undefined : `第 ${i + 1} 碼`}
              className={"size-auto h-13 min-h-[52px] flex-1 min-w-0 text-[20px] font-semibold border-border-strong bg-surface focus-visible:border-foreground" + (i === 2 ? " mr-2" : "")}
            />
          ))}
        </OTPFieldRoot>
      </div>
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      <SubmitButton kind="primary" className="w-full">驗證</SubmitButton>
    </form>
  );
}

export function MfaVerify({ factorId, next }: { factorId: string; next: string }) {
  return <CodeForm factorId={factorId} next={next} enrolling={false} />;
}

export function MfaEnroll({ next }: { next: string }) {
  const [data, setData] = useState<{ factorId: string; qr: string; secret: string } | { error: string } | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startMfaEnroll().then(setData);
  }, []);
  if (!data) return <p className="text-muted-foreground">準備中…</p>;
  if ("error" in data) return <Notice kind="error">{data.error}</Notice>;
  return (
    <div className="flex flex-col gap-5">
      <ol className="m-0 pl-5 flex flex-col gap-1 text-[14px] text-subtle-foreground">
        <li>在手機安裝 Google Authenticator 或 Microsoft Authenticator。</li>
        <li>在 App 裡按「＋」→「掃描 QR 碼」，掃下面的圖。</li>
        <li>輸入 App 顯示的 6 位數字。</li>
      </ol>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={data.qr} alt="兩步驟驗證 QR 碼" width={180} height={180} className="bg-white border border-border p-2" />
      <details className="text-[13px] text-subtle-foreground">
        <summary className="cursor-pointer">無法掃描？改用手動輸入金鑰</summary>
        <code className="block mt-2 break-all text-foreground">{data.secret}</code>
      </details>
      <CodeForm factorId={data.factorId} next={next} enrolling />
    </div>
  );
}
