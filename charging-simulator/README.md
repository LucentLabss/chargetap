# Charging port simulator

This standalone Next.js preview uses sample timestamps and sends no Fiber payments. The shared repository had no session screen or API when the card was built.

## Run locally

From the repository root, use Node.js 20.9+ and npm.

```sh
cd charging-simulator
npm ci
npm run dev
```

Open [the preview](http://127.0.0.1:3000). Choose a starting duration and tap **Start**. While the sample payment is pending the port stays Off. After two seconds the cable connects, the countdown starts and the browser plays one chime if audio is available.

Tap **Add 1 minute** while charging. After another two seconds the deadline advances by a minute without another chime or cable movement. **Stop** disables further payments and leaves the paid time intact. Wait for zero or use **Expire now** to disconnect early for testing. **Reset** starts a fresh preview and cancels any pending sample payment.

## Integrate with the session screen

Copy [components/charging-port](components/charging-port) into the frontend. It uses React, CSS Modules and browser APIs. Keep the preview page and its sample payment logic separate from the real session screen.

```tsx
// Inside the session screen's client component
const port = useRef<ChargingPortHandle>(null);

function handleStart() {
  port.current?.enableAudio();
  return startPayment();
}

function handleAddMinute() {
  port.current?.enableAudio();
  return addMinutePayment();
}

return <ChargingPort ref={port} paidUntil={session.paidUntil} />;
```

Import `useRef` from React and the named exports `ChargingPort` and `type ChargingPortHandle` from `./components/charging-port/ChargingPort`. Wire the two handlers to the corresponding buttons and use your frontend's payment functions. Call `enableAudio()` directly in the tap handler before awaiting anything. The card must be mounted at tap time.

- Pass `null` before settlement, then the backend's latest confirmed `paidUntil` as an ISO 8601 string with timezone or a Unix timestamp in **milliseconds**. Fixed-time, continuous and tap-to-extend all use the same prop. The browser compares it with its local clock.
- Keep the card mounted during payment, renewal and Stop. Retain the confirmed timestamp while waiting for updates and after Stop. Replace it when a new settlement arrives. Changing the React key on renewal would reset the simulation.
- The battery starts from one browser reading per mount, falling back to 18%. It gains one point per 30 seconds of paid charging, freezes between paid intervals and caps at 100%. A reload or a fresh mount starts a new simulation. An already full battery stays at 100%.

## Verify

In this directory, run `npx playwright install chromium` once, then `npm test`. On Linux, use `npx playwright install --with-deps chromium` if the browser needs system libraries. The tests start their own preview on port 3179 and use a controlled clock. They count Web Audio calls and CSS transitions and check battery timing, expiry, Stop and reduced motion.

Run `npm run typecheck` and `npm run build` for the TypeScript and production build checks.
