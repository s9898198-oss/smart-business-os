import Link from "next/link";
import { RequestForm } from "./request-form";

export const metadata = { title: "資料刪除申請" };

export default function DataDeletionPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-6 py-12 leading-7">
      <header><p>BOS</p><h1 className="text-3xl font-semibold">資料刪除申請</h1></header>
      <p>曾透過 Facebook 或 Instagram 聯絡商家的顧客，以及使用 BOS 的商家，都可以在這裡申請查詢、更正或刪除 BOS 保存的私訊與相關客戶紀錄。填寫表單無須登入。</p>
      <p>請填商家名稱、社群平台與大約聯絡日期，並說明希望處理的範圍。請勿提供密碼、驗證碼、證件或完整對話。BOS 客服會用你留下的地址核對身分、說明結果或必要的保留原因。後續可回覆同一封信查詢進度。</p>
      <RequestForm />
      <p>你也可以從原對話向商家提出申請，請商家向 BOS 轉達。若要刪除 Instagram 或 Facebook 中的紀錄，請另外在該平台操作。</p>
      <Link className="underline" href="/privacy">社群私訊隱私政策</Link>
    </main>
  );
}
