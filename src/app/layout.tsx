import type { Metadata, Viewport } from "next";
import "./globals.css";
import { RegisterServiceWorker } from "@/components/pwa";
import { Splash, SplashScript } from "@/components/splash";
import { BRAND_NAME, BRAND_SHORT } from "@/components/brand";
import { THEME_COLORS, themeScript } from "@/components/theme-script";
import { SPLASH_IMAGES } from "@/lib/splash-devices";

export const metadata: Metadata = {
  title: { default: BRAND_NAME, template: `%s｜${BRAND_SHORT}` },
  description: "企業智慧經營整合平台",
  applicationName: BRAND_NAME,
  // startupImage：iPhone 打開 App 瞬間的啟動圖（跟開場動畫第一格一樣），沒有的話會先白一下
  appleWebApp: { capable: true, title: BRAND_SHORT, statusBarStyle: "black-translucent", startupImage: SPLASH_IMAGES },
  // Next.js 只輸出新版的 mobile-web-app-capable；iPhone 要看到舊版這一行才會使用啟動圖
  other: { "apple-mobile-web-app-capable": "yes" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <SplashScript />
        {/* iPhone 的 Safari 預設不顯示「按下去」的樣式（:active），加一個空的觸控監聽就會顯示 */}
        <script dangerouslySetInnerHTML={{ __html: "document.addEventListener('touchstart',function(){},{passive:true});" }} />
        {/* Android 長按連結、圖片會跳「在新分頁開啟／下載」選單，CSS 擋不住，要在這裡擋掉；輸入框照常可以長按貼上 */}
        <script dangerouslySetInnerHTML={{ __html: "if(matchMedia('(hover: none) and (pointer: coarse)').matches){document.addEventListener('contextmenu',function(e){var t=e.target;if(t&&t.closest&&t.closest('input,textarea,select,[contenteditable]:not([contenteditable=\"false\"])'))return;e.preventDefault();});}" }} />
      </head>
      <body className="min-h-dvh antialiased">
        <Splash />
        {children}
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
