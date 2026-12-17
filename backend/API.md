# ChargeTap Session API Contract

All monetary amounts are integer **shannons** serialized as base-10 decimal strings.
All timestamps are **ISO 8601 UTC strings** (or `null` when unset).

---

## Health & Node Readiness

### `GET /health`
Returns server readiness, active Fiber adapter mode, simulation flag, and per-node reachability.

```json
{
  "ok": true,
  "fiberMode": "mock",
  "simulated": true,
  "nodes": [
    { "node": "payer", "reachable": true },
    { "node": "booth-a", "reachable": true },
    { "node": "booth-b", "reachable": true }
  ]
}
```
Returns HTTP `200` when all nodes are reachable, or `503` if any node check fails.

---

## Ports

### `GET /api/ports`
Lists all configured charging ports (e.g. `booth-a`, `booth-b`) with current availability and rates.

```json
{
  "ports": [
    {
      "id": "booth-a",
      "boothId": "booth-a",
      "boothLabel": "Booth A · Main Campus",
      "portLabel": "Port 1",
      "available": true,
      "activeSessionId": null,
      "pricePerMinuteShannons": "100000000",
      "maxFeeShannons": "1000000",
      "simulated": true,
      "enabled": true,
      "activeBoost": null
    }
  ]
}
```

### `GET /api/ports/:id`
Returns a single `PortDto` (or `404 PORT_NOT_FOUND`).

### `POST /api/ports/:id/boost`
Starts a short operator-triggered free boost when a customer's phone is switched off. Stored in the `boosts` table, completely separate from paid sessions and Fiber payments.

Request body (optional):
```json
{ "operatorNote": "Phone was at 0%" }
```

Response (`201 Created`):
```json
{
  "id": "uuid",
  "portId": "booth-a",
  "active": true,
  "startedAt": "2026-12-17T22:00:00.000Z",
  "expiresAt": "2026-12-17T22:02:00.000Z",
  "operatorNote": "Phone was at 0%"
}
```
Errors: `404 PORT_NOT_FOUND`, `409 PORT_BUSY`.

---

## Sessions

### `POST /api/sessions`
Starts a charging session on a port. Idempotent on `startKey`.

Request body:
```json
{
  "portId": "booth-a",
  "spendingLimitShannons": "303000000",
  "startKey": "client-generated-uuid-v4",
  "mode": "continuous",
  "initialMinutes": 1
}
```
- `mode` (optional, default `"continuous"`): `"fixed-time" | "continuous" | "tap-to-extend"` (matches `ChargingPort.tsx`).
- `initialMinutes` (optional, default `1`): integer `1..60`. In `"continuous"` mode this must be `1` (each minute is renewed automatically).
- `spendingLimitShannons` must cover at least `pricePerMinuteShannons * initialMinutes + maxFeeShannons`.

Responses:
- `201 Created` when a new session is created.
- `200 OK` when retrying with an existing `startKey` for the same `portId` (returns the existing session without creating a duplicate charge).
- `400 SPENDING_LIMIT_TOO_LOW` / `INVALID_INPUT` / `INVALID_MODE`
- `404 PORT_NOT_FOUND`
- `409 PORT_BUSY` / `START_KEY_CONFLICT` / `PORT_DISABLED`

### `GET /api/sessions/:id`
Returns current session state, `paidUntil`, spend totals, and full payment receipt history (for judge verification).

```json
{
  "id": "session-uuid",
  "portId": "booth-a",
  "boothId": "booth-a",
  "boothLabel": "Booth A · Main Campus",
  "portLabel": "Port 1",
  "startKey": "client-generated-uuid-v4",
  "mode": "continuous",
  "initialMinutes": 1,
  "status": "charging",
  "portOn": true,
  "stopped": false,
  "renewalPending": false,
  "pricePerMinuteShannons": "100000000",
  "maxFeeShannons": "1000000",
  "spendingLimitShannons": "303000000",
  "totalSpentShannons": "100010000",
  "remainingBudgetShannons": "202990000",
  "paidUntil": "2026-12-17T22:01:01.500Z",
  "paymentError": null,
  "endReason": null,
  "simulated": true,
  "fiberMode": "mock",
  "serverTime": "2026-12-17T22:00:02.000Z",
  "createdAt": "2026-12-17T22:00:00.000Z",
  "updatedAt": "2026-12-17T22:00:01.500Z",
  "stoppedAt": null,
  "endedAt": null,
  "payments": [
    {
      "id": "payment-uuid",
      "sequenceNo": 1,
      "kind": "initial",
      "minutes": 1,
      "amountShannons": "100000000",
      "maxFeeShannons": "1000000",
      "feeShannons": "10000",
      "paymentHash": "0x...",
      "state": "confirmed",
      "payerStatus": "Success",
      "boothStatus": "Paid",
      "errorMessage": null,
      "createdAt": "2026-12-17T22:00:00.100Z",
      "confirmedAt": "2026-12-17T22:00:01.500Z"
    }
  ]
}
```

### `POST /api/sessions/:id/stop`
Stops future purchases immediately. Any paid time already confirmed stays active until `paidUntil` elapses. If an in-flight payment settles after Stop, it is recorded in `payments` with `state: "settled_after_stop"` and added to `totalSpentShannons`, without extending `paidUntil` or re-enabling the port.

Response (`200 OK`): updated `SessionDto`.

### `POST /api/sessions/:id/extend`
Manual 1-minute (or `N`-minute) extension for `"tap-to-extend"` sessions. Idempotent on `extendKey`.

Request body:
```json
{
  "extendKey": "client-generated-uuid-v4",
  "minutes": 1
}
```

Responses:
- `200 OK`: updated `SessionDto` (with `renewalPending: true` while the payment settles).
- `400 MODE_NOT_EXTENDABLE` / `SPENDING_LIMIT_REACHED`
- `409 SESSION_NOT_CHARGING` / `PAYMENT_IN_FLIGHT` / `EXTEND_KEY_CONFLICT`

---

## Integrating with `ChargingPort.tsx`

The `SessionDto` fields map directly onto `charging-simulator/components/charging-port/ChargingPort.tsx`:

```tsx
<ChargingPort
  ref={port}
  paidUntil={session.paidUntil}
  mode={session.mode}
  onStop={stopSession}
  onAddMinute={session.mode === "tap-to-extend" ? extendByOneMinute : undefined}
  stopped={session.stopped}
  renewalPending={session.renewalPending}
/>
```
