import { expect, test } from "playwright/test";

const START = { name: "Start", exact: true } as const;

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: undefined });
  });
});

test("a new wallet is empty and blocks charging until it is funded", async ({ page }) => {
  await page.goto("/");
  const ckbWallet = page.getByRole("group", { name: "CKB wallet" });
  await expect(ckbWallet).toContainText("0.00");
  await expect(page.getByRole("button", START)).toBeDisabled();
  await expect(page.getByTestId("funding-needed")).toContainText("Add funds to your wallet to start");

  await page.getByRole("button", { name: "Add 100 CKB" }).click();
  await expect(ckbWallet).toContainText("100.00");
  await expect(page.getByRole("button", START)).toBeDisabled();

  await page.getByRole("button", { name: "Add 500 CKB" }).click();
  await expect(ckbWallet).toContainText("600.00");
  await expect(page.getByRole("button", START)).toBeEnabled();
  await expect(page.getByTestId("funding-needed")).toHaveCount(0);
});

test("funds each asset separately and keeps them after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add 500 CKB" }).click();
  await page.getByRole("button", { name: "Add 50 RUSD" }).click();
  await page.reload();
  await expect(page.getByRole("group", { name: "CKB wallet" })).toContainText("500.00");
  await expect(page.getByRole("group", { name: "RUSD wallet" })).toContainText("50.00");
});

test("the deposit is taken from the wallet and the unused part returns when the channel closes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add 500 CKB" }).click();
  const ckbWallet = page.getByRole("group", { name: "CKB wallet" });
  await page.getByLabel("Charging mode").selectOption({ label: "Fixed-time" });
  await expect(page.getByText("Channel deposit")).toBeVisible();

  await page.getByRole("button", START).click();
  await page.clock.runFor(2000);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(ckbWallet).toContainText("399.00");

  await page.clock.runFor(60_000 + 130_000);
  await expect(ckbWallet).toContainText("499.00");
});

test("a wallet that cannot cover the deposit of the chosen asset stays blocked", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add 500 CKB" }).click();
  await page.getByLabel("Pay with").selectOption({ label: "RUSD" });
  await expect(page.getByRole("button", START)).toBeDisabled();
  await expect(page.getByTestId("funding-needed")).toContainText("RUSD");
  await page.getByRole("button", { name: "Add 50 RUSD" }).click();
  await expect(page.getByRole("button", START)).toBeEnabled();
});
