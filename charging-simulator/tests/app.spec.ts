import { expect, test } from "playwright/test";
import { installFiberFake } from "./support/installFiberFake";

const ckb = (amount: number) => String(BigInt(amount) * 100_000_000n);

test("settings holds the username, passcode and recovery entries", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Profile" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Security" })).toBeVisible();
  await page.getByRole("link", { name: /Recovery key/ }).click();
  await expect(page).toHaveURL(/\/settings\/recovery$/);
});

test("a username can be saved and a taken one is refused", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/settings");
  const input = page.getByLabel("Username");
  await expect(input).toBeEnabled();
  await input.fill("taken_name");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That username is taken" })).toBeVisible();
  await input.fill("@Alex_99");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Username saved" })).toBeVisible();
  await expect(input).toHaveValue("alex_99");
});

test("the passcode locks on launch and after five minutes away, with a grace period between tabs", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Turn on passcode" }).click();
  await page.getByLabel("New passcode", { exact: true }).fill("123456");
  await page.getByLabel("Confirm new passcode").fill("123456");
  await page.getByRole("button", { name: "Save passcode" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Passcode turned on" })).toBeVisible();

  await page.reload();
  const lock = page.getByRole("dialog", { name: "Locked" });
  await expect(lock).toBeVisible();
  for (const digit of "000000") await lock.getByRole("button", { name: digit, exact: true }).click();
  await expect(lock.getByRole("alert")).toHaveText("Incorrect passcode");
  for (const digit of "123456") await lock.getByRole("button", { name: digit, exact: true }).click();
  await expect(lock).toBeHidden();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

  await page.clock.install();
  const setVisibility = (visibility: DocumentVisibilityState) => page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visibility);

  for (const msAway of [90_000, 240_000]) {
    await setVisibility("hidden");
    await page.clock.fastForward(msAway);
    await setVisibility("visible");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(lock).toBeHidden();
  }

  await setVisibility("hidden");
  await page.clock.fastForward(300_000);
  await setVisibility("visible");
  await expect(lock).toBeVisible();
});

test("the recovery key needs the passcode once one is set", async ({ page }) => {
  await installFiberFake(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Turn on passcode" }).click();
  await page.getByLabel("New passcode", { exact: true }).fill("246810");
  await page.getByLabel("Confirm new passcode").fill("246810");
  await page.getByRole("button", { name: "Save passcode" }).click();
  await page.getByRole("link", { name: /Recovery key/ }).click();
  await page.getByRole("button", { name: "Show recovery key" }).click();
  await expect(page.getByTestId("recovery-key")).toHaveCount(0);
  await page.getByLabel("Enter your passcode to continue").fill("000000");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Incorrect passcode" })).toBeVisible();
  await page.getByLabel("Enter your passcode to continue").fill("246810");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("recovery-key")).toHaveText(/^[0-9a-f]{64}$/);
});

test("history lives on nested routes", async ({ page }) => {
  await installFiberFake(page, {
    fundingTransactions: [
      { hash: "0x" + "ab".repeat(32), receivedShannons: ckb(500), timestampMs: 1_700_000_000_000 },
    ],
  });
  await page.goto("/wallet");
  await page.getByRole("region", { name: "Funding history" }).getByRole("link", { name: /See all/ }).click();
  await expect(page).toHaveURL(/\/wallet\/history$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Funding history" })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(1);

  await page.goto("/charge/history");
  await expect(page.getByRole("heading", { name: "Charging history" })).toBeVisible();
  await expect(page.getByText("No charging sessions yet.")).toBeVisible();
});

test("the friend username is checked against the server with a mark", async ({ page }) => {
  await installFiberFake(page, { ckbBalanceShannons: ckb(500) });
  await page.goto("/charge/friend/new");
  const start = page.getByRole("button", { name: "Start", exact: true });
  const check = page.getByTestId("username-check");
  await expect(start).toBeDisabled();
  await page.getByLabel("Friend's username").fill("@nobody_here");
  await expect(check).toHaveAttribute("data-state", "invalid");
  await expect(page.locator('.status-icon[data-state="invalid"]')).toBeVisible();
  await expect(start).toBeDisabled();
  await page.getByLabel("Friend's username").fill("@sam_q");
  await expect(check).toHaveAttribute("data-state", "valid");
  await expect(page.locator('.status-icon[data-state="valid"]')).toBeVisible();
  await expect(start).toBeEnabled();
});

test("the friend session page only appears after starting and the list shows active sessions", async ({ page }) => {
  await installFiberFake(page, { ckbBalanceShannons: ckb(500) });
  await page.goto("/charge/friend");
  await expect(page.getByText("No active friend sessions.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Friend session", exact: true })).toHaveCount(0);

  await page.getByRole("link", { name: "New" }).click();
  await expect(page).toHaveURL(/\/charge\/friend\/new$/, { timeout: 30_000 });
  await page.getByLabel("Friend's username").fill("@sam_q");
  await expect(page.getByTestId("username-check")).toHaveAttribute("data-state", "valid");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page).toHaveURL(/\/charge\/friend\/session$/, { timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Friend session", exact: true })).toContainText("@sam_q");

  await page.getByRole("link", { name: "Friend sessions" }).click();
  await expect(page.getByRole("region", { name: "Friend sessions" })).toContainText("@sam_q");
});

test("the phone layout has four tabs and a notched indicator", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installFiberFake(page);
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Primary" });
  for (const name of ["Home", "Charge", "Wallet", "Settings"]) await expect(nav.getByRole("link", { name })).toBeAttached();
  await expect(page.locator(".knob")).toBeVisible();
  await expect(page.locator(".masthead .brand")).toBeHidden();
  await nav.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test("onboarding checks the username against registered ones and sets a passcode", async ({ page }) => {
  await installFiberFake(page, { onboarded: false });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Welcome to ChargeTap" });
  await expect(dialog.getByRole("heading", { name: "Choose a username" })).toBeVisible({ timeout: 30_000 });
  const next = dialog.getByRole("button", { name: "Continue" });
  await expect(next).toBeDisabled();
  await dialog.getByLabel("Username").fill("taken_name");
  await expect(dialog.getByTestId("username-check")).toHaveAttribute("data-state", "taken");
  await expect(next).toBeDisabled();
  await dialog.getByLabel("Username").fill("fresh_one");
  await expect(dialog.getByTestId("username-check")).toHaveAttribute("data-state", "available");
  await expect(next).toBeEnabled();
  await next.click();

  await expect(dialog.getByRole("heading", { name: "Create a passcode" })).toBeVisible();
  for (const digit of "135790") await dialog.getByRole("button", { name: digit, exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Confirm your passcode" })).toBeVisible();
  for (const digit of "135790") await dialog.getByRole("button", { name: digit, exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: "Settings" }).first().click();
  await expect(page.getByLabel("Username")).toHaveValue("fresh_one", { timeout: 30_000 });
  await page.reload();
  await expect(page.getByRole("dialog", { name: "Locked" })).toBeVisible();
});
