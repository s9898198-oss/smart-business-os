import type { Metadata, Viewport } from "next";
import "./globals.css";
import { RegisterServiceWorker } from "@/components/pwa";
import { Splash, SplashScript } from "@/components/splash";
import { THEME_COLORS, themeScript } from "@/components/theme-script";

export const metadata: Metadata = {
  title: { default: "Smart Business OS", template: "%s｜Smart Business OS" },
  description: "企業智慧經營整合平台",
  applicationName: "Smart Business OS",
  appleWebApp: { capable: true, title: "SBOS", statusBarStyle: "black-translucent" },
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
      </head>
      <body className="min-h-dvh antialiased">
        <Splash />
        {children}
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
