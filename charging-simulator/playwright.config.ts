import { defineConfig } from "playwright/test";

const appUrl = "http://127.0.0.1:3179";
const productionUrl = "http://127.0.0.1:3180";
const testEnvironment = {
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_CKB_RPC_URL: "http://ckb-rpc.test/rpc",
};

export default defineConfig({
  retries: 1,
  testDir: "./tests",
  projects: [
    { name: "app", testIgnore: /pwa\.spec\.ts/, use: { baseURL: appUrl } },
    { name: "pwa", testMatch: /pwa\.spec\.ts/, use: { baseURL: productionUrl } },
  ],
  webServer: [
    {
      command: "npm run dev -- --port 3179",
      url: appUrl,
      timeout: 180_000,
      env: { ...testEnvironment, NEXT_DIST_DIR: ".next-test" },
    },
    {
      command: "npx next build && npx next start --port 3180",
      url: productionUrl,
      timeout: 240_000,
      env: { ...testEnvironment, NEXT_DIST_DIR: ".next-test-production" },
    },
  ],
});
