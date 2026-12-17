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
