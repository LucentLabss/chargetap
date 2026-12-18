import { expect, test } from "playwright/test";
import { installFiberFake } from "./support/installFiberFake";

test.beforeEach(async ({ page }) => {
  await installFiberFake(page);
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:01:00Z"));
});

test("payment, extension, Stop, expiry and reconnection", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: undefined });
    // Count real Web Audio calls, including calls that happen before settlement.
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () {
      console.log("audio enabled");
      return resume.call(this);
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (when) {
      console.log("chime");
      return start.call(this, when);
    };
    document.addEventListener("animationstart", (event) => {
      if (event.animationName.includes("cableIn")) console.log("cable in");
      if (event.animationName.includes("cableOut")) console.log("cable out");
    });
    document.addEventListener("animationend", (event) => {
      if (event.animationName.includes("cableOut")) console.log("cable out complete");
    });
  });

  const events: string[] = [];
  page.on("console", (message) => events.push(message.text()));
  const count = (event: string) => events.filter((value) => value === event).length;
  await page.goto("/charge");
  const card = page.getByRole("region", { name: "Simulated charging" });
  const overlay = page.getByRole("dialog", { name: "Simulated charging" });
  const timer = overlay.getByRole("timer");
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect(card).toContainText("18%");
  await start.click();
  await expect(page.getByText("Payment pending")).toBeVisible();
  await page.clock.runFor(1999);
  await expect(card.getByRole("status")).toHaveText("Port Off");
  await expect(overlay).toBeHidden();
  expect(count("audio enabled")).toBe(1);
  expect(count("chime")).toBe(0);

  await page.clock.runFor(1);
  await expect(overlay).toBeVisible();
  await expect(timer).toHaveText("01:00");
  await expect(page.locator("dialog:modal")).toBeVisible();
  await expect(overlay.locator("[tabindex='-1']")).toBeFocused();
  await expect.poll(() => count("cable in")).toBe(1);
  expect(count("chime")).toBe(1);
  await page.keyboard.press("Escape");
  await expect(overlay).toBeVisible();

  await page.clock.fastForward(10_000);
  await overlay.getByRole("button", { name: "Add 1 minute" }).click();
  await expect(timer).toHaveText("00:50");
  await page.clock.runFor(2000);
  await expect(timer).toHaveText("01:48");
  expect(count("audio enabled")).toBe(2);
  await overlay.getByRole("button", { name: "Stop" }).click();
  await expect(overlay.getByRole("status")).toHaveText("Stopping at expiry");
  await expect(overlay.getByRole("button", { name: "Add 1 minute" })).toBeDisabled();
  await page.clock.fastForward(17_999);
  await expect(overlay).toContainText("18%");
  await page.clock.runFor(1);
  await expect(overlay).toContainText("19%");
  await page.clock.fastForward(89_999);
  await expect(timer).toHaveText("00:01");
  expect(count("cable in")).toBe(1);
  expect(count("chime")).toBe(1);

  await page.clock.runFor(1);
  await expect(page.locator("dialog").getByRole("timer", { includeHidden: true })).toHaveText("00:00");
  await expect(page.locator("dialog")).toContainText("22%");
  await expect(overlay).toBeHidden();
  expect(count("cable out")).toBe(1);
  expect(count("cable out complete")).toBe(1);
  await expect(card.getByRole("status")).toHaveText("Port Off");
  const receipt = page.locator("summary").filter({ hasText: "Receipt (2)" });
  await receipt.press("Enter");
  await expect(page.getByText("Fiber payment hash")).toBeVisible();
  await expect(page.getByText(/^0xinvoice-\d+$/)).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(card).toContainText("22%");
  await start.click();
  await page.clock.runFor(2000);
  await expect(overlay).toBeVisible();
  expect(count("chime")).toBe(2);
});

test("reads battery once, caps at 100% and works without audio", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "AudioContext", { value: undefined });
    Object.defineProperty(navigator, "getBattery", { value: async () => {
      console.log("battery read");
      return { level: 0.99 };
    } });
  });
  let reads = 0;
  page.on("console", (message) => { if (message.text() === "battery read") reads++; });
  await page.goto("/charge");
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("99%")).toBeVisible();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("100%")).toBeVisible();
  expect(reads).toBe(1);
});

test("late wake-up accrues only paid time", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => {
      throw new Error("Battery access denied");
    } });
  });
  await page.goto("/charge");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.clock.fastForward(180_000);
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("20%")).toBeVisible();
});

test("expiry and reset on a small screen with reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => ({ level: 0.42 }) });
  });
  await page.goto("/charge");
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("42%")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.getByLabel("Starting time").fill("3");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  const overlay = page.getByRole("dialog");
  await expect(overlay.getByRole("timer")).toHaveText("03:00");
  expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, width: 360, height: 800 });
  const cableSlot = await overlay.locator('[class*="cableSlot"]').boundingBox();
  expect(cableSlot).not.toBeNull();
  if (cableSlot) {
    expect(cableSlot.x + cableSlot.width / 2).toBe(180);
    expect(cableSlot.y + cableSlot.height).toBe(800);
  }
  await page.clock.fastForward(180_000);
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("48%")).toBeVisible();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("region", { name: "Simulated charging" }).getByText("42%")).toBeVisible();
});

for (const mode of ["Fixed-time", "Continuous"]) {
  test(`${mode} shows Stop without a manual renewal button`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "getBattery", { value: async () => ({ level: 0.5 }) });
    });
    await page.goto("/charge");
    await page.getByRole("button", { name: "Charging mode" }).click();
    await page.getByRole("option", { name: mode }).click();
    await expect(page.getByText("Starting time")).toHaveCount(0);
    if (mode === "Fixed-time") {
      const duration = page.getByRole("spinbutton", { name: "Charging duration (minutes)" });
      await duration.fill("0");
      await expect(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
      await duration.fill("61");
      await expect(page.getByRole("button", { name: "Start", exact: true })).toBeDisabled();
      await duration.fill("8");
    } else {
      await expect(page.getByRole("spinbutton")).toHaveCount(0);
    }
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.clock.runFor(2000);
    const overlay = page.getByRole("dialog");
    await expect(overlay.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(overlay.getByRole("button", { name: "Add 1 minute" })).toHaveCount(0);
    if (mode === "Fixed-time") {
      const remaining = overlay.getByRole("timer", { name: "Session time remaining" });
      await expect(remaining).toHaveText("08:00");
      await page.clock.runFor(61_000);
      await expect(remaining).toHaveText("06:59");
      await expect(overlay.getByRole("timer", { name: "Current paid minute" })).toHaveText("00:59");
    }
  });
}

test("the starting time is a slider capped at 60 minutes and Continuous hides it", async ({ page }) => {
  await page.goto("/charge");
  const slider = page.getByLabel("Starting time");
  await expect(slider).toHaveAttribute("max", "60");
  await slider.fill("45");
  await expect(page.getByText("Quote · 45 min")).toBeVisible();
  await page.getByRole("button", { name: "Charging mode" }).click();
  await page.getByRole("option", { name: "Continuous" }).click();
  await expect(slider).toHaveCount(0);
  await expect(page.getByText("Quote · 1 min")).toBeVisible();
});

test("fixed-time stops and ends billing at full battery before the chosen duration", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => ({ level: 0.99 }) });
  });
  await page.goto("/charge");
  await page.getByRole("button", { name: "Charging mode" }).click();
  await page.getByRole("option", { name: "Fixed-time" }).click();
  await page.getByRole("spinbutton", { name: "Charging duration (minutes)" }).fill("8");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  const overlay = page.getByRole("dialog");
  await expect(overlay.getByRole("timer", { name: "Current paid minute" })).toHaveText("01:00");
  await expect(overlay.getByRole("timer", { name: "Session time remaining" })).toHaveText("08:00");
  await page.clock.runFor(30_000);
  await expect(overlay).toBeHidden();
  await expect(page.getByRole("region", { name: "Simulated charging" })).toContainText("100%");
  await page.clock.fastForward(120_000);
  await expect(page.getByRole("region", { name: "Session controls" })).toContainText("Battery full");
  await expect(page.getByText("Receipt (2)", { exact: true })).toHaveCount(0);
});

test("continuous renews across the first minute and stops on demand", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => ({ level: 0.5 }) });
  });
  await page.goto("/charge");
  await page.getByRole("button", { name: "Charging mode" }).click();
  await page.getByRole("option", { name: "Continuous" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  const overlay = page.getByRole("dialog");
  const minute = overlay.getByRole("timer", { name: "Current paid minute" });
  const elapsed = overlay.getByRole("timer", { name: "Elapsed time" });
  await expect(minute).toHaveText("01:00");
  await expect(elapsed).toHaveText("00:00");
  await page.clock.runFor(50_000);
  await expect(minute).toHaveText("00:10");
  await expect(elapsed).toHaveText("00:50");
  await page.clock.runFor(11_000);
  await expect(minute).toHaveText("00:59");
  await expect(elapsed).toHaveText("01:01");
  await overlay.getByRole("button", { name: "Stop" }).click();
  await expect(overlay).toBeHidden();
  await expect(page.getByRole("region", { name: "Session controls" })).toContainText("Charging stopped");
  await expect(page.getByText("Receipt (2)", { exact: true })).toBeVisible();
});
