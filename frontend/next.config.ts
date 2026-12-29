import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Compression would buffer server-sent events (AI streaming, terminal output).
  compress: false,
  poweredByHeader: false,
  reactStrictMode: true,
  // A second line of defence should HTML ever slip through a sanitizer (docs/MONACO_DOMPURIFY.md).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; frame-ancestors 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
