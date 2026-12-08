import type { NextConfig } from "next";

// 第一階段：所有後台頁面都依登入身分即時產生，不使用 Cache Components。
// （Next.js 16 的 cacheComponents 預設開啟；後台以權限正確為優先，暫時關閉。
//  下一個 Next.js 大版本會強制開啟，屆時再評估，已記錄在 PROJECT_PROGRESS.md。）
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
