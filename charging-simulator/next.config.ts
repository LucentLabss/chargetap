import net from "node:net";
import path from "node:path";
import type { NextConfig } from "next";

net.setDefaultAutoSelectFamilyAttemptTimeout(5_000);

const chargingApiUrl = process.env.CHARGING_API_URL ?? "http://127.0.0.1:4000";

const ISOLATION_HEADERS = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
];

const config: NextConfig = {
  devIndicators: false,
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  turbopack: { root: path.join(__dirname, "..") },
  async headers() {
    return [
      { source: "/:path*", headers: ISOLATION_HEADERS },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  async rewrites() {
    return [{ source: "/api/charging/:path*", destination: `${chargingApiUrl}/api/charging/:path*` }];
  },
};
export default config;
