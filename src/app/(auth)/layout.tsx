export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh flex flex-col items-center px-5 pt-[12vh] pb-10">
      <div className="w-full max-w-[380px] flex flex-col gap-6">
        <p className="m-0 text-[13px] font-medium tracking-wide text-muted-foreground">SMART BUSINESS OS</p>
        {children}
      </div>
    </main>
  );
}
