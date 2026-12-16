# Charging port simulator

This standalone Next.js preview uses sample timestamps and sends no Fiber payments. The shared repository had no session screen or API when the card was built.

## Run locally

From the repository root, use Node.js 20.9+ and npm.

```sh
cd charging-simulator
npm ci
npm run dev
```

Open [the preview](http://127.0.0.1:3000). Choose a mode and starting duration, then tap **Start**. While the sample payment is pending the port stays Off. After two seconds the full-screen overlay opens, the cable slides in from the bottom centre and the browser plays one chime if audio is available.

In tap-to-extend mode, tap **Add 1 minute** while charging. After another two seconds the deadline advances by a minute without another chime or cable movement. **Stop** leaves the paid time intact. At zero the battery percentage freezes, the cable slides out and the session page returns. Use **Expire now** to test that sequence without waiting. **Reset** starts a fresh preview and cancels any pending sample payment.

## Integrate with the session screen

Copy [components/charging-port](components/charging-port) into the frontend. It uses React, CSS Modules and browser APIs. Keep the preview page and its sample payment logic separate from the real session screen.

```tsx
// Inside the session screen's client component
const port = useRef<ChargingPortHandle>(null);

function handleStart() {
  port.current?.enableAudio();
  return startPayment();
}

return (
  <ChargingPort
    ref={port}
    paidUntil={session.paidUntil}
    mode={mode}
    onStop={stopFuturePayments}
    onAddMinute={addMinutePayment}
    stopped={stopped}
    renewalPending={renewalPending}
  />
);
```

Import `useRef` from React and the named exports `ChargingPort` and `type ChargingPortHandle` from `./components/charging-port/ChargingPort`. Wire `handleStart` to the session page's Start button. The overlay enables audio directly on Add 1 minute before invoking `onAddMinute`.

- Pass `null` before settlement, then the backend's latest confirmed `paidUntil` as an ISO 8601 string with timezone or a Unix timestamp in **milliseconds**. Fixed-time, continuous and tap-to-extend all use the same prop. The browser compares it with its local clock.
- Pass `mode` as `fixed-time`, `continuous` or `tap-to-extend`. The overlay always displays Stop and displays Add 1 minute in tap-to-extend mode. The session screen owns payment and Stop handling. Pass `stopped` and `renewalPending` to reflect their current state in the overlay.
- Keep the card mounted during payment, renewal and Stop. Retain the confirmed timestamp while waiting for updates and after Stop. Replace it when a new settlement arrives. Changing the React key on renewal would reset the simulation.
- The battery starts from one browser reading per mount, falling back to 18%. It gains one point per 30 seconds of paid charging, freezes between paid intervals and caps at 100%. A reload or a fresh mount starts a new simulation. An already full battery stays at 100%.

## Verify

In this directory, run `npx playwright install chromium` once, then `npm test`. On Linux, use `npx playwright install --with-deps chromium` if the browser needs system libraries. The tests start their own preview on port 3179 and use a controlled clock. They check overlay coverage, cable placement, animations, chimes, mode controls, battery timing, expiry, Stop and reduced motion.

Run `npm run typecheck` and `npm run build` for the TypeScript and production build checks.
