import { expect, test } from "playwright/test";

test.beforeEach(async ({ page }) => {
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
    document.addEventListener("transitionrun", (event) => {
      if (event.propertyName === "transform") console.log("cable moved");
    });
  });

  const events: string[] = [];
  page.on("console", (message) => events.push(message.text()));
  const count = (event: string) => events.filter((value) => value === event).length;
  await page.goto("/");
  const card = page.getByRole("region", { name: "Simulated charging" });
  const timer = card.getByRole("timer");
  const start = page.getByRole("button", { name: "Start", exact: true });
  await expect(card).toContainText("18%");
  await start.click();
  await expect(page.getByText("Payment pending")).toBeVisible();
  await page.clock.runFor(1999);
  await expect(card.getByRole("status")).toHaveText("Port Off");
  await expect(timer).toHaveText("00:00");
  expect(count("audio enabled")).toBe(1);
  expect(count("chime")).toBe(0);

  await page.clock.runFor(1);
  await expect(card.getByRole("status")).toHaveText("Port On");
  await expect(timer).toHaveText("01:00");
  await expect.poll(() => count("cable moved")).toBe(1);
  expect(count("chime")).toBe(1);

  await page.clock.fastForward(10_000);
  await page.getByRole("button", { name: "Add 1 minute" }).click();
  await expect(timer).toHaveText("00:50");
  await page.clock.runFor(2000);
  await expect(timer).toHaveText("01:48");
  expect(count("audio enabled")).toBe(2);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(card.getByRole("status")).toHaveText("Port On");
  await page.clock.fastForward(17_999);
  await expect(card).toContainText("18%");
  await page.clock.runFor(1);
  await expect(card).toContainText("19%");
  await page.clock.fastForward(89_999);
  await expect(timer).toHaveText("00:01");
  expect(count("cable moved")).toBe(1);
  expect(count("chime")).toBe(1);

  await page.clock.runFor(1);
  await expect(card.getByRole("status")).toHaveText("Port Off");
  await expect(timer).toHaveText("00:00");
  await expect.poll(() => count("cable moved")).toBe(2);
  await page.clock.fastForward(60_000);
  await expect(card).toContainText("22%");
  await start.click();
  await page.clock.runFor(2000);
  await expect(card.getByRole("status")).toHaveText("Port On");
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
  await page.goto("/");
  await expect(page.getByText("99%")).toBeVisible();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByText("Port On")).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByText("100%")).toBeVisible();
  expect(reads).toBe(1);
});

test("late wake-up accrues only paid time", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => {
      throw new Error("Battery access denied");
    } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByText("Port On")).toBeVisible();
  await page.clock.fastForward(180_000);
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByText("20%")).toBeVisible();
});

test("manual expiry and reset on a small screen with reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getBattery", { value: async () => ({ level: 0.42 }) });
  });
  await page.goto("/");
  await expect(page.getByText("42%")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.getByRole("button", { name: "3 min" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.clock.runFor(2000);
  await expect(page.getByRole("timer")).toHaveText("03:00");
  await page.clock.fastForward(35_000);
  await page.getByRole("button", { name: "Expire now" }).click();
  await page.clock.fastForward(60_000);
  await expect(page.getByText("Port Off")).toBeVisible();
  await expect(page.getByText("43%")).toBeVisible();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByText("42%")).toBeVisible();
});
