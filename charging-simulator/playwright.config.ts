import { defineConfig } from "playwright/test";

const baseURL = "http://127.0.0.1:3179";
export default defineConfig({
  testDir: "./tests",
  use: { baseURL },
  webServer: {
    command: "npm run dev -- --port 3179",
    url: baseURL,
    env: { NEXT_TELEMETRY_DISABLED: "1", NEXT_DIST_DIR: ".next-test" },
  },
});
