# ChargeTap Backend

Persistent Node.js + TypeScript + SQLite backend and Fiber payment worker for ChargeTap.

## Prerequisites

- Node.js `22.13+` (tested on `v22.22.1`; uses built-in `node:sqlite`, `node:test`, and `--experimental-strip-types` with zero runtime npm dependencies).
- npm `10+` (for `typescript` and `@types/node` devDependencies).

## Quick Start (Mock Fiber Mode)

```sh
cd backend
npm install
cp .env.example .env
npm run dev
```

The server listens on `http://127.0.0.1:4000` by default (`FIBER_MODE=mock`), seeds `booth-a` and `booth-b` in `./data/chargetap.db`, and starts the background payment/renewal worker.

## Switching to Live Fiber Testnet Nodes

Once the Fiber owner provides the testnet RPC URLs for the funded payer node and Booth A / Booth B receiver nodes, update `.env`:

```env
FIBER_MODE=live
FIBER_CURRENCY=Fibt
PAYER_RPC_URL=http://<payer-host>:8227
BOOTH_A_RPC_URL=http://<booth-a-host>:8228
BOOTH_B_RPC_URL=http://<booth-b-host>:8229
```

Start the server (`npm run dev` or `npm run build && npm start`), verify node connectivity at `GET /health`, and run the live multi-booth smoke check:

```sh
npm run smoke:live
```

## Verification

```sh
npm run typecheck
npm run build
npm test
```

## Architecture & Safety Guarantees

- **Idempotent Start & Extend**: `POST /api/sessions` is idempotent on `startKey`; `POST /api/sessions/:id/extend` is idempotent on `extendKey`. A partial unique SQLite index prevents two active sessions on the same port.
- **Persist-Before-Send**: Every invoice and `payment_hash` is persisted in SQLite (`invoice_created`) before calling `send_payment`. Network/timeout errors during `send_payment` keep the payment `in_flight` and track the original hash rather than creating duplicate invoices.
- **Dual Confirmation**: `paidUntil` only advances once **both** the payer reports `Success` (`get_payment`) and the booth reports `Paid` (`get_invoice`), guarded by `credited_at_ms` so a payment hash can never be applied twice.
- **Fee-Aware Spending Cap**: Before sending, the worker verifies `totalSpent + rate + maxFee <= spendingLimit`.
- **Stop & Expiry Isolation**: `Stop` blocks all new invoices immediately; any in-flight payment that settles afterwards is recorded as `settled_after_stop` without extending `paidUntil` or turning the port back on. Elapsed sessions switch off at `paidUntil` even if a renewal payment is still pending.
- **Simulation Disclosure**: Ports report `simulated: true` (`PORT_SIMULATED=true`) when driven by the simulated port controller instead of physical hardware, and `fiberMode: "mock"` when running without live Fiber testnet nodes.

See [API.md](API.md) for the full HTTP contract and `ChargingPort.tsx` integration guide.

## Fiber Channel Charging (`/api/charging`)

[src/fiber](src/fiber) implements the wallet-funded multi-booth charging flow used by the PWA. The user's own browser Fiber node opens a single private one-way channel to the Router/Hub node (`FIBER_MERCHANT_RPC_URL`), and can pay any configured booth (`FIBER_BOOTH_A_RPC_URL`, `FIBER_BOOTH_B_RPC_URL`) through multi-hop routing using that same channel balance. Unused funds return to the user when the idle channel is closed. Active sessions, `boothId`, payment hash receipts, and claimed usernames are persisted in SQLite (`DB_PATH`), and pending expiry, renewal, and idle-close timers are restored on server startup.

Fixed-time renews one minute at a time up to `requestedMinutes`. Continuous renews while the channel covers the next minute. A personal session in either mode can include `batteryMinutes` to cap billing at the expected time to 100%. The app stops charging at full battery by posting `{"reason":"battery-full"}` to the session's stop route. A sponsored recipient can stop their own sponsored session with `POST /api/charging/sponsored/:id/stop`. Continuous sessions end immediately on Stop. A payment already sent to Fiber can still settle, and it does not grant more charging time after Stop.

- `src/fiber/channel`: Fiber JSON-RPC client, merchant/booth and wallet node gateways, assets, quotes, CKB address encoding and on-chain balance reads. This folder has no Node-only imports, so the simulator reuses it in the browser.
- `src/fiber/charging`: the charging service (sessions, multi-booth invoice routing, `paidUntil`, renewals, idle close, SQLite stores, payment receipts) and its wallet-action protocol.
- `src/fiber/http`: the `/api/charging` routes, mounted by `src/http.ts` when `FIBER_MERCHANT_P2P_ADDRESS` is set (when set, `GET /health` checks Router + all booth nodes, and the legacy custodial `/api/ports` worker is disabled unless `ENABLE_LEGACY_PORTS_WORKER=true`).

Routes (all except `GET /api/charging/booths` require the `x-chargetap-account-id` header and use `{ "error": { "code", "message" } }`): `GET /api/charging/booths`, `POST /api/charging/sessions` (accepts optional `boothId`), `GET /api/charging/sessions/:id`, `POST /api/charging/sessions/:id/extend`, `POST /api/charging/sessions/:id/stop`, `GET/PUT/DELETE /api/charging/username`, `GET /api/charging/usernames/:name`, `GET /api/charging/sponsored`, and `GET /api/charging/friend-sessions`. A session response carries a `pendingAction` (`open-channel` or `pay-invoice`) that the user's wallet performs with its own node; the backend verifies the result on the selected booth's node and records each settled `paymentHash` in `payments`. Without `FIBER_MERCHANT_P2P_ADDRESS`, `/api/charging/*` (other than `/booths` when unmounted) answers `503 CHARGING_NOT_CONFIGURED`.

The 3-node Docker topology (Router + Booth A + Booth B), route channel setup (`npm run fiber:setup-routes`), tunnels, wallet funding and deployment steps are in the [repository README](../README.md#local-setup-and-test-guide); it also lists the log lines that identify each failure. `FIBER_LIVE_RPC_URL=http://127.0.0.1:8227 npm test` also runs `test/fiber/merchantNode.live.test.ts` against a real node.
