# Charging port simulator

This standalone Next.js preview drives the charging port from Fiber payment channels. By default it runs against a simulated Fiber network and sends no real payments. See [Fiber payments](#fiber-payments) to point it at a real node.

## Run locally

From the repository root, use Node.js 20.9+ and npm. The simulator links the sibling `charging-app-api` package for its shared types and demo mode, so keep both directories side by side.

```sh
cd charging-simulator
npm ci
npm run dev
```

Open [the preview](http://127.0.0.1:3000). Choose a mode, starting duration and asset, then tap **Start**. While the payment is pending the port stays Off. After two seconds the full-screen overlay opens, the cable slides in from the bottom centre and the browser plays one chime if audio is available.

In tap-to-extend mode, tap **Add 1 minute** while charging. After another two seconds the deadline advances by a minute without another chime or cable movement. **Stop** leaves the paid time intact. At zero the battery percentage freezes, the cable slides out and the session page returns. Use **Expire now** to test that sequence without waiting. **Reset** starts a fresh preview and discards the current session; an open channel stays open until the idle close.

## Fiber payments

Charging time is paid for from a Fiber payment channel between the user's wallet node and the merchant node. The merchant side lives in the [charging-app-api](../charging-app-api/README.md) server, and this app is its wallet client.

The server owns every decision that involves money or time: the quote, channel reuse, invoices, `paidUntil`, renewals, and the idle close with its refund. The wallet never reports success. The server's session carries a `pendingAction` (`open-channel` or `pay-invoice`), the wallet performs it with its own Fiber node, and the server checks the outcome on the merchant node. The channel and the payments travel over Fiber's peer-to-peer connection, not through the API. The API contract is in the server's README.

[lib/wallet-session](lib/wallet-session) is the wallet side. [walletSessionController.ts](lib/wallet-session/walletSessionController.ts) starts a session, performs the actions the server asks for through a `WalletFiberGateway`, and polls until the payment settles. [useChargingSession.ts](lib/wallet-session/useChargingSession.ts) wraps it for React and [page.tsx](app/page.tsx) shows the usage.

Each chargetap account has one wallet, kept in `localStorage` by [walletRepository.ts](lib/wallet-session/walletRepository.ts) until the backend provides storage. Implement `WalletRepository` against the backend to replace it. In node mode the wallet's `nodeRpcUrl` points at the user's own Fiber node, which holds the funds (CKB, or accepted UDTs such as RUSD).

### Wallet panel

The panel above the charging port is the user's wallet. Start stays disabled until the wallet can cover the quote's channel deposit, and the page says how much is needed. The deposit is locked in the channel when a session starts, and whatever is unused returns to the wallet when the channel closes after the idle period.

In simulated mode the panel shows one row per accepted asset with buttons to add funds. In node mode funds live on the user's own Fiber node, so the panel asks for that node's RPC URL, saves it on the wallet and shows whether the node answers. The browser calls that RPC directly, so the node must allow requests from this page's origin (CORS).

### Simulated and real nodes

By default (`NEXT_PUBLIC_FIBER_MODE=simulated`) the browser runs the same charging service and a simulated Fiber network in memory, imported from `charging-app-api/core`. No server or node is needed. A new wallet is empty: use the wallet panel to add simulated CKB or RUSD, which is kept in this browser's `localStorage`.

For real nodes:

1. Start the merchant node and `charging-app-api` as described in the repository README.
2. Copy [.env.example](.env.example) to `.env.local` and set `NEXT_PUBLIC_FIBER_MODE=node`. Set `CHARGING_APP_API_URL` if the API is not on `http://127.0.0.1:4000`.
3. Give the wallet a `nodeRpcUrl` for the user's own Fiber node.

The browser only calls `/api/charging`, which Next.js proxies to the server (see [next.config.ts](next.config.ts)). The account header it sends is a placeholder until the server gets real authentication.

## Integrate with the session screen

Copy [components/charging-port](components/charging-port) into the frontend. It uses React, CSS Modules and browser APIs. Keep the preview page separate from the real session screen, which should use the wallet session controller from [lib/wallet-session](lib/wallet-session) for payments.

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

In this directory, run `npx playwright install chromium` once, then `npm test`.  On Linux, use `npx playwright install --with-deps chromium` if the browser needs system libraries. The tests start their own preview on port 3179 and use a controlled clock. They check overlay coverage, cable placement, animations, chimes, mode controls, battery timing, expiry, Stop and reduced motion. [tests/walletSessionController.spec.ts](tests/walletSessionController.spec.ts) checks the wallet controller. The service, gateways and HTTP routes are tested in `charging-app-api`.

Run `npm run typecheck` and `npm run build` for the TypeScript and production build checks.
