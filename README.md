# chargetap

Pay for phone charging by the minute. Use one balance across participating booths with Fiber Network.

| Part | Folder | What it is |
| --- | --- | --- |
| Fiber Router & Booth nodes | `compose.yml`, `fiber-node/`, `fiber-booth-a/`, `fiber-booth-b/` | Three `nervos/fiber:0.10.1` testnet nodes: the **Router** (`fiber-node`, RPC `8227`, public p2p `8228`), **Booth A** (`fiber-booth-a`, RPC `8237`), and **Booth B** (`fiber-booth-b`, RPC `8247`). |
| Backend | [backend](backend/README.md) | Node.js server. `src/fiber` runs the charging service: quotes, channel checks on the Router, per-booth invoices & verification, `paidUntil`, renewals, idle close, SQLite persistence, usernames and friend sessions under `/api/charging`. |
| App | [charging-simulator](charging-simulator/README.md) | Next.js installable PWA. The user's wallet is a Fiber node running in their browser (WASM), so the funds stay in the user's custody. Supports Booth selection and `?booth=` QR deep links. |

```
 phone / desktop browser                         your machine or server
┌──────────────────────────┐   /api/charging   ┌───────────────────────────┐
│ ChargeTap PWA            │ ────────────────► │ Backend (port 4000)       │
│  └ Fiber node in browser │                   │  quotes, sessions, booths │
└─────────────┬────────────┘                   └───┬─────────┬─────────┬───┘
              │ Fiber p2p (wss)                    │ 8227    │ 8237    │ 8247
              ▼                                    ▼         ▼         ▼
        ┌───────────────────┐  public ch   ┌───────────┐   ┌───────────┐
        │ Router / Hub      ├─────────────►│ Booth A   │   │ Booth B   │
        │ (p2p 8228)        ├─────────────►└───────────┘   └───────────┘
        └───────────────────┘  public ch (via Docker LAN)
```

How a session works: the backend quotes it, the browser node opens one private one-way channel to the **Router**, then the backend issues invoices on whichever booth the customer selected (**Booth A** or **Booth B**). The browser node pays through the Router over Fiber multi-hop routing using the same channel balance. The backend verifies every payment on the target booth's node and only then moves `paidUntil` forward. When the channel has been idle, the backend closes it and the unused balance returns to the user.

## Local setup and test guide

This is the exact path used to get a working end-to-end test on testnet, including a real phone. Follow it in order.

### 0. Prerequisites

- Node.js 22.13+ (the backend uses `node:sqlite` and `--experimental-strip-types`) and npm.
- Docker with Compose.
- `cloudflared` if you want to test from a phone (any tool that gives you public HTTPS and WSS URLs works).
- A Chromium browser. The WASM node needs `SharedArrayBuffer`, which the app enables through COOP/COEP headers.
- About 400 testnet CKB in total: roughly 200 for the merchant node and 200 or more for the test wallet.

### 1. Run the Router, Booth A, and Booth B Fiber nodes

1. Copy `.env.example` to `.env` and set `FIBER_SECRET_KEY_PASSWORD`.
2. Put distinct throwaway testnet CKB private keys (64 hex characters, no `0x`) in `fiber-node/ckb/key`, `fiber-booth-a/ckb/key`, and `fiber-booth-b/ckb/key`, and run `chmod 600 fiber-*/ckb/key`.
3. Start all three nodes and check them:

```sh
npm run fiber:start
npm run fiber:status      # wait for all 3 to report "healthy"
npm run fiber:info        # Router node_info JSON
npm run fiber:info:booth-a
npm run fiber:info:booth-b
npm run fiber:logs        # follow Router log
```

On first start each container copies its template to `config.yml`. Those folders are git-ignored because they hold keys. Apply the following to `fiber-node/config.yml` (the Router), and set `open_channel_auto_accept_min_ckb_funding_amount: 100000000` on Booth A and Booth B too:

```yaml
fiber:
  open_channel_auto_accept_min_ckb_funding_amount: 100000000
  tlc_fee_proportional_millionths: 0
```

Setting `tlc_fee_proportional_millionths: 0` on the Router keeps multi-hop routing fees zero for your booths during the demo (otherwise also set `CHARGING_ROUTING_FEE_BUFFER_SHANNONS=1000000` in `backend/.env`). Restart after editing: `docker compose restart`.

### 2. Fund the Router & Booths, then open routing channels

The Router needs enough testnet CKB to accept user channels (**~200 CKB**) plus open two public outbound channels to Booth A and Booth B (**~150 CKB each**), so fund the Router with **~500 testnet CKB** from the [testnet faucet](https://faucet.nervos.org/) (and give Booth A / Booth B ~100 CKB each for channel opens).

Run the setup script to print the `ckt1…` addresses, connect peers over Docker LAN, and open public channels from Router → Booth A and Router → Booth B:

```sh
npm run fiber:setup-routes
```

Wait ~1 minute for the funding transactions to confirm, then copy the printed `backend/.env` lines (`FIBER_MERCHANT_P2P_ADDRESS`, `FIBER_MERCHANT_RPC_URL`, `FIBER_BOOTH_A_RPC_URL`, `FIBER_BOOTH_B_RPC_URL`). Only the Router (`8228`) needs a public `wss` tunnel for phones; Booth A and Booth B talk over local RPC (`8237`, `8247`) and internal Docker LAN.

### 3. Configure and run the backend

```sh
cd backend
npm ci
cp .env.example .env
```

In `backend/.env` set the Router's public P2P address and the three node RPC URLs:

```env
FIBER_MERCHANT_P2P_ADDRESS=/ip4/127.0.0.1/tcp/8228/ws/p2p/<router peer id>
FIBER_MERCHANT_RPC_URL=http://127.0.0.1:8227
FIBER_BOOTH_A_RPC_URL=http://127.0.0.1:8237
FIBER_BOOTH_B_RPC_URL=http://127.0.0.1:8247
FIBER_CURRENCY=Fibt
```

Leaving `FIBER_MERCHANT_P2P_ADDRESS` empty disables `/api/charging` (it answers `503 CHARGING_NOT_CONFIGURED`). `.env` is read only at startup, so restart the backend after changing it. Check `GET /health` to confirm the Router, Booth A, and Booth B are all reachable.

```sh
npm run dev
```

`127.0.0.1` only works for a browser on the same machine as the node. Phones and other devices need the public address from step 5.

### 4. Run the app

Use a production build. `next dev` does not finish starting the 16 MB WASM node.

```sh
cd charging-simulator
npm ci
cp .env.example .env.local
npm run build && npm run start     # http://127.0.0.1:3000
```

The app proxies `/api/charging` to the backend (`CHARGING_API_URL`, default `http://127.0.0.1:4000`). Wait until the header shows **Wallet online**. The first start downloads the WASM and connects to the Fiber bootnodes.

### 5. Test from a phone: two tunnels

A phone needs two public URLs, because the app and the merchant's p2p port are different services:

```sh
cloudflared tunnel --url http://localhost:3000     # the app, over HTTPS
cloudflared tunnel --url http://localhost:8228     # the merchant's p2p port, over WSS
```

Use the second URL as the merchant address in `backend/.env`, with the host and port 443:

```env
FIBER_MERCHANT_P2P_ADDRESS=/dns4/<second-tunnel-host>/tcp/443/wss/p2p/<peer id>
```

Restart the backend. Why both tunnels are needed:

- An HTTPS page cannot open plain `ws://` (mixed content), so the merchant must be on `wss`. Cloudflare passes the websocket upgrade through to port 8228. You can check it with a real client: `new WebSocket("wss://<host>/")` should open and receive about 177 bytes, which is the Fiber handshake. A plain `curl` over HTTP/2 shows a misleading 502.
- If the address is `127.0.0.1`, the phone looks for a merchant on itself and waits forever. The wallet shows `Invalid parameter: Peer Pubkey(…)'s feature not found, waiting for peer to send Init message` and, after 45 s, says it could not reach the merchant.
- Quick tunnels get a new random hostname on every restart. If you restart `cloudflared`, update `.env` and restart the backend. A fixed hostname needs a named Cloudflare tunnel.

### 6. Fund the wallet and run a session

1. Open the app and finish onboarding: username, then an optional six-digit passcode.
2. **Wallet** shows the deposit address (`ckt1…`). Send 200+ testnet CKB from the faucet. The balance appears after the transaction confirms and refreshes every 8 s, and when you return to the app.
3. **Charge**: choose a mode and start. The log sequence to expect: the browser logs `Trying to open a channel`, the merchant log shows the open request accepted, the channel becomes ready, the first invoice is paid, and the port turns on with a countdown.
4. **Pay for a friend**: use a second browser profile or device with its own wallet and username. Start from the first one with the friend's username. The friend's app jumps to the Charge screen and the port follows the sponsor's paid time.
5. Stop paying and wait for the idle close. The channel closes and the unused balance returns to the wallet.

Money-moving steps on a real network can take a minute or more.

### Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `waiting for peer to send Init message` (retries for 45 s) | The device cannot reach the merchant. Use a `wss` address the device can open (step 5). |
| Merchant log: `less than required auto-accept minimum … pending manual acceptance` | Missing `open_channel_auto_accept_min_ckb_funding_amount` (step 1). |
| Merchant log: `capacity not enough: need more capacity, value=100.0` | The merchant has no testnet CKB (step 2). |
| Merchant log: `Failed to call CKB RPC: error decoding response body` | The public testnet RPC (`testnet.ckbapp.dev`) is flaky. Fiber retries up to 5 times. Point `fiber.rpc_url` at another endpoint such as `https://testnet.ckb.dev/rpc` if it persists. |
| Browser log: `reestablishing too long, shutting down it forcefully`, `InvalidState … NegotiatingFunding` | A channel the merchant never accepted was cleaned up. Fix the merchant cause above, then reset the session and start a new one. |
| A session shows Failed and will not recover | Failed sessions are final. Press **Reset** on the Charge screen and start again. |
| Deposit does not appear | It needs a confirmed transaction. Wait a minute, then reopen or refocus the app. |
| The wallet never reaches "online" | The page must be cross-origin isolated (COOP/COEP headers from `next.config.ts`). Use the production build, not `next dev`. |
| `Malicious gossip peer … PolicyRejectedMessage` | A public peer's gossip was rejected. Harmless. |

## Checks

```sh
cd backend && npm run typecheck && npm test
cd ../charging-simulator && npx playwright install chromium && npm run typecheck && npm test
```

The Playwright suite replaces the browser node, charging API and CKB RPC with fakes ([tests/support/installFiberFake.ts](charging-simulator/tests/support/installFiberFake.ts)), so it never moves money. `FIBER_LIVE_RPC_URL=http://127.0.0.1:8227 npm test` in `backend` also runs a live test against the merchant node.

## Taking it to a real deployment

What the local test hides and what is still open:

1. **Merchant node on a server.**
   - Run the compose file on a host with a stable address. Open only p2p `8228`. Keep `8227` private, and keep the Fiber secret key password and `fiber-node/ckb/key` out of git.
   - Fund the merchant wallet. Each accepted channel locks `auto_accept_channel_ckb_funding_amount` of the merchant's own CKB until the channel closes, so size the wallet for concurrent users.
   - Set `fiber.announced_addrs` in `fiber-node/config.yml` to the public address.
2. **TLS for the p2p port.** Browsers need `wss`. Put a reverse proxy (nginx, Caddy or Cloudflare) in front of `8228` that terminates TLS on 443 and forwards websocket upgrades. Then use `/dns4/<your-domain>/tcp/443/wss/p2p/<peer id>` as `FIBER_MERCHANT_P2P_ADDRESS`. Keep the app and the p2p endpoint on stable domains so wallets can reconnect.
3. **App and backend hosting.** Serve the app with `npm run build && npm run start` behind HTTPS and keep the COOP/COEP headers. Set `CHARGING_API_URL` to the backend at build time, because the rewrite is baked into the build. The backend needs Node 22.13+. Its database (`DB_PATH`) and `usernames.json` next to it need persistent storage. Charging sessions are in memory, so a restart loses them. Persisting sessions is the main backend task left.
4. **Authentication.** The account id sent to the backend (`x-chargetap-account-id`) is the browser node's public key, a placeholder, and usernames are claimed against it without proof. Add real auth, such as signing a challenge with the node key, before using anything but testnet.
5. **Mainnet.** The code is configured for testnet: the bootnodes, `chain: testnet`, `FIBER_CURRENCY=Fibt`, the `ckt` address prefix, the CKB RPC (`NEXT_PUBLIC_CKB_RPC_URL`) and the RUSD UDT. Changing them also needs the mainnet contract scripts and bootnodes in the Fiber config.
6. **Assumptions to confirm on real funds.**
   - CKB: 1 CKB per minute, 100 CKB reserve, 100 CKB minimum funding.
   - RUSD: 8 decimals, which is assumed.
   - Fee and route handling for UDT payments has not been exercised.
7. **Wallet custody.** The recovery key is stored unencrypted in the browser's `localStorage`. The passcode only locks the UI. Losing site data without a backup loses the wallet.
