"use server";
import { revalidatePath } from "next/cache";
import type { FormResult } from "@/components/ui/action-form";
import { authorizeTenantAction } from "@/lib/tenant";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { enabledProviders, socialConfig } from "@/lib/social/sync";
import { prepareRetry, sendRetry } from "@/lib/social/retry";

export async function retryPost(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = String(form.get("slug") ?? "");
  const postId = String(form.get("postId") ?? "");
  const accountId = String(form.get("accountId") ?? "");
  const expected = String(form.get("previous") ?? "");
  const auth = await authorizeTenantAction(slug, { module: "social", permission: "settings.manage" }, "social.retry");
  if (!auth.ok) return { ok: false, message: auth.message };
  const { tenant, user } = auth.ctx;
  const cfg = socialConfig();
  const key = cfg.keys.postforme;
  const admin = createAdminClient();
  if (cfg.tenantSlug !== tenant.slug || !key || !(await enabledProviders(admin, tenant.id)).has("postforme")) {
    return { ok: false, message: "請先開啟這家商家的 Post for Me 同步。" };
  }
  const [post, account, target, previous] = await Promise.all([
    admin.from("social_posts").select("external_id").eq("tenant_id", tenant.id).eq("id", postId).eq("provider", "postforme").is("missing_since", null).maybeSingle(),
    admin.from("social_accounts").select("external_id, platform, order_id").eq("tenant_id", tenant.id).eq("id", accountId).eq("provider", "postforme").is("missing_since", null).maybeSingle(),
    admin.from("social_post_targets").select("result").eq("tenant_id", tenant.id).eq("post_id", postId).eq("account_id", accountId).maybeSingle(),
    admin.from("social_post_retries").select("id, created_at, original_external_id, account_external_id, remote_id").eq("tenant_id", tenant.id)
      .eq("post_id", postId).eq("account_id", accountId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (!post.data || !account.data || target.data?.result !== "failed" || previous.error || (previous.data?.id ?? "") !== expected) {
    return { ok: false, message: "這筆狀態已更新，請重新整理後查看。" };
  }
  let prepared: Awaited<ReturnType<typeof prepareRetry>>;
  try {
    prepared = await prepareRetry(key, post.data.external_id, account.data.external_id, account.data.platform, previous.data);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "無法確認原貼文，請稍後重試。" };
  }
  const claim = await admin.from("social_post_retries").insert({
    tenant_id: tenant.id, post_id: postId, account_id: accountId, original_external_id: post.data.external_id,
    account_external_id: account.data.external_id, source_external_id: prepared.source,
  }).select("id").single();
  if (!claim.data) return { ok: false, message: claim.error?.code === "23505" ? "這筆重發已受理，請等待平台結果。" : "無法建立重發紀錄，請稍後再試。" };
  const attempt = claim.data.id;
  let result: NonNullable<FormResult>;
  try {
    const sent = await sendRetry(key, attempt, prepared.body);
    if (sent.rejected) {
      const release = await admin.from("social_post_retries").delete().eq("tenant_id", tenant.id).eq("id", attempt);
      result = { ok: false, message: release.error ? "請管理員核對重發紀錄。" : `Post for Me 拒絕重發（${sent.status}），請確認帳號和素材後再試。` };
    } else {
      await admin.from("social_post_retries").update({ remote_id: sent.id }).eq("tenant_id", tenant.id).eq("id", attempt);
      result = { ok: true, message: "重發已送出，平台回報後會更新這筆結果。" };
    }
  } catch {
    // The provider may have accepted the POST. Retain the claim and reconcile by external_id on sync.
    result = { ok: false, message: "平台尚未確認是否受理。請先在 Post for Me 核對，BOS 會在同步時更新。" };
  }
  revalidatePath(`/app/${slug}/social`);
  if (account.data.order_id) revalidatePath(`/app/${slug}/order/${account.data.order_id}`);
  await writeAudit({ tenantId: tenant.id, actorId: user.id, actorEmail: user.email, action: "social.retry",
    targetType: "social_post", targetId: postId, summary: `手動重新發布：${result.message}`, after: { accountId, attempt } });
  return result;
}
