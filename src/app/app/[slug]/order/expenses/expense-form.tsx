import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { moneyInputValue } from "@/lib/pricing";
import { addExpense, editExpense } from "./actions";

export const KIND: Record<string, string> = { ad: "廣告", subscription: "訂閱", topup: "儲值", other: "其他" };
export const ALLOC: Record<string, string> = { company: "公司自己用", case: "歸某一個案件", shared: "多案共用（按服務天數攤）" };

/**
 * 「新增支出」表單：公司費用頁、從今日總覽點「＋新增支出」開的頁面共用同一份（業主 12/13）。
 * back="home"：記錄後直接回今日總覽，看當月更新後的數字；不給就留在原頁、清空欄位，方便連續記好幾筆。
 */
export function ExpenseForm({ slug, today, orders, back }: { slug: string; today: string; orders: { id: string; name: string }[]; back?: "home" }) {
  return (
    <ActionForm action={addExpense} hidden={back ? { slug, back } : { slug }} submit="記錄" kind={back ? "primary" : "secondary"} resetOnSuccess={!back}>
      <div className="grid gap-3 md:grid-cols-4">
        <L label="類型"><Select name="kind" defaultValue="ad">{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
        <L label="廠商／名稱"><Input name="vendor" maxLength={60} placeholder="廣告廠商" /></L>
        <L label="日期"><Input name="paidOn" type="date" required defaultValue={today} /></L>
        <L label="金額（元）"><Input name="amount" inputMode="decimal" required placeholder="39990" /></L>
        <L label="歸屬"><Select name="allocation" defaultValue="company">{Object.entries(ALLOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
        <L label="案件" hint="歸某一個案件時才需要" className="md:col-span-2">
          <Select name="orderId" defaultValue=""><option value="">（不指定）</option>{orders.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
        </L>
        <L label="狀態"><Select name="status" defaultValue="paid"><option value="paid">已付</option><option value="expected">預計扣款</option></Select></L>
        <L label="備註" className="md:col-span-3"><Input name="note" maxLength={500} /></L>
        <label className="flex items-center gap-2 text-[14px] self-end pb-2"><input type="checkbox" name="vendorCut" className="size-4" />廣告廠商抽成（÷1.2 拆成媒體費＋服務費）</label>
      </div>
    </ActionForm>
  );
}

export type EditableExpense = {
  id: string; kind: string; vendor: string; paid_on: string; amount: number; status: string; allocation: string; order_id: string | null; note: string; vendorCut: boolean;
};

/**
 * 修改一筆支出（業主 12/17：輸錯了只能作廢、沒有編輯鍵）。欄位跟新增一樣，帶入原本的內容。
 * 只改日期、歸屬、狀態、備註 → 直接改；改了金額、類型、廠商 → 舊的標「已更正」，換成正確的一筆（記錄看得到改前改後）。
 */
export function EditExpenseForm({ slug, e, orders }: { slug: string; e: EditableExpense; orders: { id: string; name: string }[] }) {
  return (
    <ActionForm action={editExpense} hidden={{ slug, id: e.id }} submit="儲存修改" kind="primary">
      <div className="grid gap-3 md:grid-cols-4">
        <L label="類型"><Select name="kind" defaultValue={e.kind}>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
        <L label="廠商／名稱"><Input name="vendor" maxLength={60} defaultValue={e.vendor} /></L>
        <L label="日期"><Input name="paidOn" type="date" required defaultValue={e.paid_on} /></L>
        <L label="金額（元）"><Input name="amount" inputMode="decimal" required defaultValue={moneyInputValue(e.amount)} /></L>
        <L label="歸屬"><Select name="allocation" defaultValue={e.allocation}>{Object.entries(ALLOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
        <L label="案件" hint="歸某一個案件時才需要" className="md:col-span-2">
          <Select name="orderId" defaultValue={e.order_id ?? ""}><option value="">（不指定）</option>{orders.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</Select>
        </L>
        <L label="狀態"><Select name="status" defaultValue={e.status === "expected" ? "expected" : "paid"}><option value="paid">已付</option><option value="expected">預計扣款</option></Select></L>
        <L label="備註" className="md:col-span-3"><Input name="note" maxLength={500} defaultValue={e.note} /></L>
        <label className="flex items-center gap-2 text-[14px] self-end pb-2"><input type="checkbox" name="vendorCut" defaultChecked={e.vendorCut} className="size-4" />廣告廠商抽成（÷1.2 拆成媒體費＋服務費）</label>
      </div>
      <p className="m-0 text-[12px] text-muted-foreground">改了金額、類型或廠商：原本那筆會標「已更正」留著對帳，換成正確的一筆，不會重複算。</p>
    </ActionForm>
  );
}
