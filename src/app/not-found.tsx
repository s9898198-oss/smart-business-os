import Link from "next/link";

export default function NotFound() {
  return (
    <main className="min-h-[70dvh] flex items-center justify-center px-5">
      <div className="max-w-[360px] flex flex-col gap-3">
        <h1 className="m-0 text-[20px] font-semibold">找不到頁面或沒有權限</h1>
        <p className="m-0 text-subtle-foreground">這個網址不存在，或是你的帳號沒有權限查看。如果你認為這是錯誤，請聯絡你的商家老闆或平台管理員。</p>
        <Link href="/select" className="text-[14px] underline underline-offset-4">回到我的工作區</Link>
      </div>
    </main>
  );
}
