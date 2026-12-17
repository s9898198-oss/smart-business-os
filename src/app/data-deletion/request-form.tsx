"use client";

import { useActionState } from "react";
import { submitPrivacyRequest } from "./submit";

export function RequestForm() {
  const [state, submit, pending] = useActionState(submitPrivacyRequest, null);
  if (state?.ok) return <p role="status">客服已收到申請。請留意你填寫的信箱。</p>;
  return (
    <form action={submit} className="space-y-4">
      <label className="block">回覆信箱
        <input className="block w-full rounded border p-2" name="email" type="email"
          autoComplete="email" maxLength={254} required />
      </label>
      <label className="block">商家或社群帳號名稱
        <input className="block w-full rounded border p-2" name="merchant" maxLength={120} required />
      </label>
      <label className="block">申請內容
        <textarea className="block w-full rounded border p-2" name="details" rows={4} maxLength={1500} required />
      </label>
      <div hidden aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" /></div>
      {state?.error && <p role="alert">{state.error}</p>}
      <button className="rounded border px-4 py-2" disabled={pending} type="submit">{pending ? "送出中…" : "送出申請"}</button>
    </form>
  );
}
