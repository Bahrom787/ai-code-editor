import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Compression would buffer server-sent events (AI streaming, terminal output).
  compress: false,
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
