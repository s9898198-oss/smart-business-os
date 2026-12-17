import { afterEach, expect, it, vi } from "vitest";
import { submitPrivacyRequest } from "@/app/data-deletion/submit";
import { sendMail } from "@/lib/mailer";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/mailer", () => ({ sendMail: vi.fn() }));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

function request(email: string) {
  const form = new FormData();
  form.set("email", email);
  form.set("merchant", "測試工作區");
  form.set("details", "申請刪除測試紀錄");
  return form;
}

it("delivers only to the private mailbox and suppresses an immediate duplicate", async () => {
  vi.stubEnv("BOS_PRIVACY_RECIPIENT", "support@example.test");
  vi.mocked(sendMail).mockResolvedValue({ sent: true });
  const form = request("tester@example.test");
  form.set("to", "arbitrary@example.test");
  expect(await submitPrivacyRequest(null, form)).toEqual({ ok: true });
  expect(sendMail).toHaveBeenCalledWith("support@example.test", expect.any(String), expect.any(Array));
  expect((await submitPrivacyRequest(null, form))?.ok).toBe(false);
  expect(sendMail).toHaveBeenCalledTimes(1);
});

it("reports a delivery failure without exposing the private recipient", async () => {
  vi.stubEnv("BOS_PRIVACY_RECIPIENT", "private@example.test");
  vi.mocked(sendMail).mockResolvedValue({ sent: false, reason: "private@example.test rejected" });
  const state = await submitPrivacyRequest(null, request("delivery@example.test"));
  expect(state?.ok).toBe(false);
  expect(JSON.stringify(state)).not.toContain("private@example.test");
});

it("does not claim delivery when the destination is missing or the form is invalid", async () => {
  vi.stubEnv("BOS_PRIVACY_RECIPIENT", "");
  expect((await submitPrivacyRequest(null, request("tester@example.test")))?.ok).toBe(false);
  vi.stubEnv("BOS_PRIVACY_RECIPIENT", "support@example.test");
  expect((await submitPrivacyRequest(null, request("invalid")))?.ok).toBe(false);
  expect(sendMail).not.toHaveBeenCalled();
});
