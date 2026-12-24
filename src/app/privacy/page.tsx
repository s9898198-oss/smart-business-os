import Link from "next/link";

export const metadata = { title: "社群私訊隱私政策" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-6 py-12 leading-7">
      <header><p>BOS</p><h1 className="text-3xl font-semibold">社群私訊隱私政策</h1></header>
      <p>商家授權 BOS 連結社群帳號後，可在自己的工作區查看顧客詢問、辨識待回覆的對話及管理客戶紀錄。本政策說明使用 Facebook 或 Instagram 私訊功能時的資料處理方式。</p>
      <section><h2 className="text-xl font-semibold">使用哪些資料？</h2>
        <p>BOS 使用商家授權的帳號、商業資產識別碼、帳號名稱與授權憑證來確認連結。收到私訊時，會處理訊息及對話識別碼、傳送者識別碼、可取得的名稱、訊息內容、方向和時間，以顯示對話及計算收訊數量。來訊的人不會自動加入商家的客戶名單，只有商家手動對應後才會成為客戶。</p>
      </section>
      <section><h2 className="text-xl font-semibold">誰能處理這些資料？</h2>
        <p>商家工作區內有權限的人員可查看對話與客戶資料。BOS 使用 Meta 提供的介面取得授權資料、Vercel 處理網站請求、Supabase 儲存紀錄。提供服務、排除故障或依法處理申請時，相關人員依職務需要處理資料。商家在 Instagram 或 Meta Business Suite 回覆顧客。</p>
      </section>
      <section><h2 className="text-xl font-semibold">資料保存與解除連結</h2>
        <p>授權憑證經加密儲存。商家可在 BOS「串接管理」中斷 Instagram 連結以停止該連結的新收訊。中斷後，已儲存的對話與客戶紀錄可能繼續保留於原商家工作區，供商家查閱或處理顧客請求。</p>
      </section>
      <section><h2 className="text-xl font-semibold">查詢、更正或刪除</h2>
        <p>商家與顧客都可以向 BOS 提出申請。我們會先核對申請人的身分與資料範圍，再回覆處理結果。若有依法必須保留的部分，會說明原因。</p>
        <Link className="underline" href="/data-deletion">資料刪除說明與申請表</Link>
      </section>
    </main>
  );
}
