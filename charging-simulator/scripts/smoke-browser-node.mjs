import { chromium } from "playwright";

const baseUrl = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:3190";
const browser = await chromium.launch();
const page = await browser.newPage();
page.on("console", (message) => {
  if (["error", "warning"].includes(message.type())) console.log(`[browser ${message.type()}]`, message.text().slice(0, 300));
});
page.on("pageerror", (error) => console.log("[pageerror]", error.message.slice(0, 300)));

await page.goto(`${baseUrl}/wallet`);
console.log("crossOriginIsolated:", await page.evaluate(() => window.crossOriginIsolated));
const startedAt = Date.now();
try {
  await page.getByTestId("deposit-address").waitFor({ timeout: 180_000 });
  console.log(`node ready after ${Math.round((Date.now() - startedAt) / 1000)}s`);
  console.log("deposit address:", await page.getByTestId("deposit-address").innerText());
  console.log("status:", await page.getByRole("status").first().innerText());
  console.log("balances:", (await page.getByRole("group").allInnerTexts()).join(" | ").replace(/\n/g, " "));
} catch {
  console.log("node did not become ready; page text:", (await page.locator("main").innerText()).slice(0, 400));
}
await browser.close();
