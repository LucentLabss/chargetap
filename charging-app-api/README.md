# charging-app-api

Express API that sells phone-charging time over Fiber payment channels. It owns everything that involves money or time: quotes, channel reuse, invoices, `paidUntil`, renewals, and the idle channel close with its refund. Browsers and wallets never see the merchant node.

## Run

Needs Node.js 20.12+ and the merchant Fiber node from the repository's `compose.yml`.

```sh
cd charging-app-api
npm ci
cp .env.example .env   # edit the values, the server reads .env on startup
npm run dev            # tsx watch, restarts on change
```

For production, `npm run build` bundles `dist/main.js` and `npm start` runs it.

Variables already set in the environment take precedence over `.env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FIBER_MERCHANT_P2P_ADDRESS` | required | Public multiaddr of the merchant node, including `/p2p/<peer id>`. Wallets use it to connect. |
| `FIBER_MERCHANT_RPC_URL` | `http://127.0.0.1:8227` | Merchant node JSON-RPC. |
| `FIBER_MERCHANT_RPC_AUTH_TOKEN` | none | Biscuit bearer token, if the node requires one. |
| `FIBER_INVOICE_CURRENCY` | `Fibt` | `Fibt` on testnet, `Fibb` on mainnet. |
| `HOST`, `PORT` | `127.0.0.1`, `4000` | Listen address. |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | How long shutdown waits for in-flight requests. |

## Structure

```
src/
  main.ts            loads configuration, wires the service, starts listening, registers shutdown
  app.ts             builds the Express app: body parsing, routes, 404 and error handling
  shutdown.ts        graceful shutdown
  config/            environment parsing and validation
  routes/            URL to controller wiring
  controllers/       translate HTTP into service calls
  middleware/        account resolution, 404, error mapping
  core/              framework-free Fiber integration (see below)
tests/               vitest
```

### Graceful shutdown

`SIGINT` and `SIGTERM` (and an uncaught exception or unhandled rejection, which exit with code 1) stop the server accepting connections, let in-flight requests finish, close idle keep-alive connections, stop the service timers, and exit. `/health` answers 503 once shutdown begins so load balancers drain it. If requests are still open after `SHUTDOWN_TIMEOUT_MS` the remaining connections are closed and the process exits with code 1. Sessions are held in memory, so a restart loses them. Use a persistent `SessionStore` before running more than one instance.

## API

All `/api` routes need an account. The account comes from the `x-chargetap-account-id` header, which is a placeholder: replace `resolveAccountIdFromHeader` in [requireAccount.ts](src/middleware/requireAccount.ts) with the real session authentication before exposing this API.

| Call | Purpose |
| --- | --- |
| `POST /api/charging/sessions` | Start a session with `walletNodePublicKey`, `mode`, `requestedMinutes` and `assetId`. Returns the session. |
| `GET /api/charging/sessions/:id` | Read the session and advance it. Poll while a wallet action is pending. |
| `POST /api/charging/sessions/:id/extend` | Charge one more minute. |
| `POST /api/charging/sessions/:id/stop` | Stop future charges. Paid time is kept. |
| `GET /health` | Liveness. |

The wallet never reports success. The session carries a `pendingAction` that tells the wallet what to do next, either `open-channel` or `pay-invoice`, and the service verifies the outcome on its own node. The channel and the payments travel over Fiber's peer-to-peer connection, not through this API. Responses are described by [contract.ts](src/core/charging-service/contract.ts).

## Core

[src/core](src/core) has no Express, React or Node-only dependencies, so the same code runs in this server and, through the `charging-app-api/core` export, in the charging simulator's in-browser demo mode. It contains the charging service and session state machine, the merchant and wallet Fiber RPC gateways, the quote and asset definitions, and a simulated Fiber network.

## Tests

`npm test` runs the service lifecycle, the Fiber RPC gateways against a stub node, the HTTP routes, shutdown and configuration. Set `FIBER_LIVE_RPC_URL` (for example `http://127.0.0.1:8227/`) to include a check against a running merchant node.
