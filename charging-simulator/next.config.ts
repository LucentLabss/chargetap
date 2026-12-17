import path from "node:path";
import type { NextConfig } from "next";

const chargingApiUrl = process.env.CHARGING_APP_API_URL ?? "http://127.0.0.1:4000";

const config: NextConfig = {
  devIndicators: false,
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["charging-app-api"],
  turbopack: { root: path.join(__dirname, "..") },
  async rewrites() {
    return [{ source: "/api/charging/:path*", destination: `${chargingApiUrl}/api/charging/:path*` }];
  },
};
export default config;
