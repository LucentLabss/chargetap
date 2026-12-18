# ChargeTap app

An installable PWA for paying for phone charging by the minute with Fiber. The user's wallet is a Fiber node running **in their browser** (`@nervosnetwork/fiber-js`, WASM), so the funds stay in their custody and the wallet keeps working if our servers are down. Only charging sessions need the backend, because that is where the merchant node lives.

## Screens

- **Home** (`/`): total balance, usage, the latest charging sessions with a link to the full list at `/charge/history`, and buttons to start charging, add funds or pay for a friend.
- **Charge** (`/charge`): pick a mode, duration and asset, then start. The browser node opens a channel to the merchant node and pays per minute while the simulated port shows the charging. If the wallet cannot cover the channel deposit, the app redirects to the Wallet screen with the shortfall. If a friend is paying for you, the port follows their session and a banner says so.
- **Pay for a friend** (`/charge/friend`): lists your active friend sessions. **New** opens `/charge/friend/new`, where the username is checked against the server as you type (a check mark or a cross) and Start opens `/charge/friend/session`, which shows that session and lets you stop or add a minute. Your node pays the invoices and the friend's Charge screen turns their port on while paid time remains. A wallet runs one session at a time, so starting a friend session needs your own to be finished.
- **Wallet** (`/wallet`): balances per asset, the deposit address, a testnet faucet link and the latest deposits, with all of them at `/wallet/history`.
- **Settings** (`/settings`): username, passcode and wallet recovery (`/settings/recovery`).

## Username and passcode

- A username is claimed against the browser node's public key through `/api/charging/username` on the backend (persisted to `usernames.json` next to the database). There is no real authentication yet, so treat usernames as a testnet convenience.
- A friend session is a normal session whose `beneficiaryUsername` is set. The sponsor's wallet performs every payment, and the beneficiary only reads `paidUntil` from `/api/charging/sponsored`, so they never see invoices.
- The optional six-digit passcode (PBKDF2 hash in `localStorage`) locks the app on launch and after five minutes in the background, and gates showing the recovery key. It stops someone with your unlocked phone, but it does not encrypt the wallet key in `localStorage`.

## Run locally

Node.js 20.9+ and npm. The app imports the wallet-side Fiber code from [backend/src/fiber](../backend/src/fiber) through the `@fiber/*` alias, so keep both directories side by side.

```sh
cd charging-simulator
npm ci
cp .env.example .env.local
npm run dev
```

Start the backend and merchant node as described in the repository README. For a production-like run with the service worker, use `npm run build && npm run start`.

Poppins is loaded from Google Fonts, which needs a network connection the first time. The page must be cross-origin isolated because the WASM node needs `SharedArrayBuffer`. [next.config.ts](next.config.ts) sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on every route. Anything else that embeds cross-origin content must allow it.

## The in-browser wallet

- A 32-byte **recovery key** is created on first run and stored in `localStorage`. The node's keys and its database name derive from it, so the same key restores the same wallet on another device. **Anyone with the key controls the funds.** Back it up from the Wallet screen. It is stored unencrypted in this version.
- The browser cannot open raw TCP, so it connects to peers over WebSocket. The merchant node must be reachable on a `/ws/` or `/wss/` multiaddr, and `FIBER_MERCHANT_P2P_ADDRESS` in the backend must be that address. Local development can use `/ip4/127.0.0.1/tcp/8228/ws/p2p/<node id>`. A deployed merchant needs a TLS proxy for `wss`.
- Balances come from the public CKB RPC (`NEXT_PUBLIC_CKB_RPC_URL`, default testnet) and from the node's own channels.
- The deposit address is the node's funding lock script as a CKB address (`ckt…` on testnet). Send testnet CKB to it, then wait for confirmation. Whatever a session does not use returns to the wallet when the backend closes the idle channel.

## Install

Open the app in Chrome, Edge or Safari and use the **Install** button in the header (or the browser's install option, or Share > Add to Home Screen on iOS). The service worker caches the app shell so it opens offline, and it only registers in production builds.

## Fiber payments

The backend owns every decision that involves money or time: the quote, channel reuse, invoices, `paidUntil`, renewals, and the idle close with its refund. The wallet never reports success. The server's session carries a `pendingAction` (`open-channel` or `pay-invoice`), the browser node performs it, and the backend checks the outcome on the merchant node. Channel and payments travel over Fiber's peer-to-peer connection, not through the API.

Fixed-time accepts a whole number of minutes and pays in one-minute installments up to that duration. Continuous renews in one-minute installments while the channel can fund them. Both stop at 100% simulated battery. Stop ends continuous charging immediately and prevents further renewal. Invoices already settled are charged in whole minutes, and the channel returns unused funds when it closes.

[lib/wallet-session](lib/wallet-session) is the session side, and [lib/fiber-node](lib/fiber-node) starts and exposes the browser node. The browser only calls `/api/charging`, which Next.js proxies to the backend (`CHARGING_API_URL`, default `http://127.0.0.1:4000`). The account id it sends is the node's public key, as a placeholder until the backend has real authentication.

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
    onBatteryFull={stopAtFullBattery}
    onAddMinute={addMinutePayment}
    stopped={stopped}
    renewalPending={renewalPending}
  />
);
```

Import `useRef` from React and the named exports `ChargingPort` and `type ChargingPortHandle` from `./components/charging-port/ChargingPort`. Wire `handleStart` to the session page's Start button. The overlay enables audio directly on Add 1 minute before invoking `onAddMinute`.

- Pass `null` before settlement, then the backend's latest confirmed `paidUntil` as an ISO 8601 string with timezone or a Unix timestamp in **milliseconds**. Fixed-time, continuous and tap-to-extend all use the same prop. The browser compares it with its local clock.
- Pass `mode` as `fixed-time`, `continuous` or `tap-to-extend`. The overlay always displays Stop and displays Add 1 minute in tap-to-extend mode. The session screen owns payment and Stop handling. Pass `stopped` and `renewalPending` to reflect their current state in the overlay.
- Keep the card mounted during payment, renewal and Stop. Use the confirmed timestamp from each response. A renewal extends it, while an immediate Stop can shorten it. Call the session stop API with `battery-full` from `onBatteryFull`. Changing the React key on renewal would reset the simulation.
- The battery starts from one browser reading per mount, falling back to 18%. It gains one point per 30 seconds of paid charging, freezes between paid intervals and caps at 100%. A reload or a fresh mount starts a new simulation. An already full battery stays at 100%.

## Verify

Run `npx playwright install chromium` once, then `npm test`. The `app` project starts a dev server on port 3179 and the `pwa` project builds and serves the production app on port 3180 to check the manifest, the service worker and offline loading. Tests use a controlled clock.

[tests/support/installFiberFake.ts](tests/support/installFiberFake.ts) replaces the browser node, the charging API and the CKB RPC in the page, so these tests never load the WASM node or move money. [scripts/smoke-browser-node.mjs](scripts/smoke-browser-node.mjs) starts the real WASM node against a running production server (`SMOKE_BASE_URL`). The service, gateways and routes are tested in [backend](../backend) (`npm test`).

Run `npm run typecheck` and `npm run build` for the TypeScript and production build checks.
