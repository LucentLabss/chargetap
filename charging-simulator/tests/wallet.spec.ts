import { expect, test } from "playwright/test";
import { FAKE_DEPOSIT_ADDRESS_PREFIX, installFiberFake } from "./support/installFiberFake";

const SHANNONS_PER_CKB = 100_000_000n;
const ckb = (wholeUnits: number) => (BigInt(wholeUnits) * SHANNONS_PER_CKB).toString();

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
});

test("the page is cross-origin isolated so the in-browser node can run", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/");
  expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
});

test("the dashboard shows the balance, usage and an empty history for a new wallet", async ({ page }) => {
  await installFiberFake(page, { ckbBalanceShannons: ckb(1234) });
  await page.goto("/");
  await expect(page.getByTestId("balance-total")).toHaveText("1,234.00");
  await expect(page.getByRole("status").first()).toHaveText("Wallet online");
  await expect(page.getByText("No charging sessions yet")).toBeVisible();
  await expect(page.getByRole("link", { name: "Start charging" })).toHaveAttribute("href", "/charge");
  await expect(page.getByRole("link", { name: "Add funds" })).toHaveAttribute("href", "/wallet");
});

test("the wallet screen shows balances, the deposit address and the funding history", async ({ page }) => {
  await installFiberFake(page, {
    ckbBalanceShannons: ckb(300),
    rusdBalanceBaseUnits: ckb(25),
    fundingTransactions: [
      { hash: "0xaaaa1111bbbb2222", receivedShannons: ckb(400), timestampMs: Date.UTC(2026, 0, 1, 9, 30) },
      { hash: "0xcccc3333dddd4444", receivedShannons: ckb(111), timestampMs: Date.UTC(2025, 11, 31, 20, 0), fromChannel: true },
    ],
  });
  await page.goto("/wallet");
  await expect(page.getByRole("group", { name: "CKB wallet" })).toContainText("300.00");
  await expect(page.getByRole("group", { name: "RUSD wallet" })).toContainText("25.00");
  await expect(page.getByTestId("deposit-address")).toContainText(FAKE_DEPOSIT_ADDRESS_PREFIX);
  await expect(page.getByRole("link", { name: "Get testnet CKB" })).toHaveAttribute("href", "https://faucet.nervos.org/");

  const history = page.getByRole("region", { name: "Funding history" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(history.getByRole("listitem").first()).toContainText("Deposit");
  await expect(history.getByRole("listitem").first()).toContainText("+400.00 CKB");
  await expect(history.getByRole("listitem").nth(1)).toContainText("Channel refund");
  await expect(history.getByRole("link", { name: "0xaaaa1111…" })).toHaveAttribute(
    "href",
    "https://testnet.explorer.nervos.org/transaction/0xaaaa1111bbbb2222",
  );
});

test("a wallet with no deposits says so", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/wallet");
  await expect(page.getByText("No deposits yet.")).toBeVisible();
});

test("starting a session without enough funds redirects to the wallet with the shortfall", async ({ page }) => {
  await installFiberFake(page, { ckbBalanceShannons: ckb(50) });
  await page.goto("/charge");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page).toHaveURL(/\/wallet\?asset=ckb&shortfall=6100000000$/);
  await expect(page.getByTestId("funding-notice")).toContainText("61.00 CKB more");
  await expect(page.getByRole("group", { name: "CKB wallet" })).toContainText("50.00");
});

test("the deposit leaves the wallet, the session is recorded and the dashboard shows what was spent", async ({ page }) => {
  await installFiberFake(page, { ckbBalanceShannons: ckb(500) });
  await page.goto("/charge");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Stop" }).click();
  await page.clock.runFor(10 * 60_000);
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.getByRole("link", { name: "Wallet" }).click();
  await page.clock.runFor(15_000);
  await expect(page.getByRole("group", { name: "CKB wallet" })).toContainText("389.00");
  await expect(page.getByRole("group", { name: "CKB wallet" })).toContainText("110.00 CKB in an open channel");

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByTestId("balance-total")).toHaveText("499.00");
  const recent = page.getByRole("region", { name: "Recent charging" });
  await expect(recent.getByRole("listitem")).toHaveCount(1);
  await expect(recent.getByRole("listitem")).toContainText("Tap-to-extend · 1 min");
  await expect(recent.getByRole("listitem")).toContainText("−1.00 CKB");
  await expect(page.getByRole("region", { name: "Usage" })).toContainText("1 min");
});

test("the recovery key is hidden until asked for and a malformed key cannot be restored", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/settings/recovery");
  await expect(page.getByTestId("recovery-key")).toHaveCount(0);
  await page.getByRole("button", { name: "Show recovery key" }).click();
  await expect(page.getByTestId("recovery-key")).toHaveText(/^[0-9a-f]{64}$/);
  const restore = page.getByRole("button", { name: "Restore wallet" });
  await expect(restore).toBeDisabled();
  await page.getByLabel("Restore from a recovery key").fill("not a key");
  await expect(restore).toBeDisabled();
  await page.getByLabel("Restore from a recovery key").fill("ab".repeat(32));
  await expect(restore).toBeEnabled();
});
