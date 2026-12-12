import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";

export type AuditEntry = {
  tenantId: string | null;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  result?: "success" | "denied" | "failed";
  targetType?: string;
  targetId?: string;
  summary: string;
  before?: unknown;
  after?: unknown;
};

/** 寫入操作紀錄。紀錄只能由伺服器新增，沒有人可以修改或刪除。 */
export async function writeAudit(e: AuditEntry) {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? h.get("x-real-ip") ?? null;
  const { error } = await createAdminClient().from("audit_logs").insert({
    tenant_id: e.tenantId,
    actor_id: e.actorId,
    actor_email: e.actorEmail,
    action: e.action,
    result: e.result ?? "success",
    target_type: e.targetType ?? null,
    target_id: e.targetId ?? null,
    summary: e.summary,
    before: e.before ?? null,
    after: e.after ?? null,
    source: "web",
    ip,
  });
  if (error) console.error("[audit] 寫入失敗", error.message);
}

export const ACTION_LABELS: Record<string, string> = {
  "tenant.create": "新增商家",
  "integration.connect": "連結第三方帳號",
  "integration.disconnect": "中斷第三方帳號",
  "integration.settings": "修改串接設定",
  "tenant.update": "修改商家資料",
  "tenant.status": "變更商家狀態",
  "entitlement.update": "修改功能授權",
  "module.register": "新增功能（功能目錄）",
  "module.update": "修改功能（功能目錄）",
  "invitation.create": "寄出邀請",
  "invitation.resend": "重寄邀請",
  "invitation.revoke": "取消邀請",
  "invitation.accept": "接受邀請",
  "membership.role": "變更角色",
  "membership.status": "停用／啟用成員",
  "membership.read": "讀取員工名單",
  "test_record.create": "新增測試資料",
  "test_record.read": "讀取測試資料",
  "auth.mfa_enrolled": "設定兩步驟驗證",
  "auth.mfa_disabled": "關閉兩步驟驗證",
  "auth.passkey_login": "Face ID 登入",
  "auth.passkey_added": "新增 Face ID 裝置",
  "auth.passkey_removed": "移除 Face ID 裝置",
  "catalog.product": "修改商品",
  "catalog.price": "修改價格方案",
  "catalog.bundle": "修改組合內容",
  "catalog.promotion": "修改優惠",
  "catalog.modules": "修改成交後開通功能",
  "partner.update": "修改合作夥伴",
  "partner.invite": "邀請合作夥伴登入",
  "revenue_share.update": "修改分潤規則",
  "crm.customer": "修改客戶資料",
  "crm.identity": "綁定／解除客戶管道",
  "crm.consent": "記錄聯絡同意",
  "crm.task": "修改追蹤任務",
  "crm.note": "新增客戶備註",
  "crm.stages": "修改銷售階段",
  "quote.update": "修改報價",
  "quote.convert": "報價成交轉案件",
  "order.create": "新增案件",
  "order.update": "修改案件",
  "order.cancel": "取消案件",
  "payment.create": "登記收款",
  "payment.confirm": "確認收款",
  "cost.update": "記錄成本",
};
