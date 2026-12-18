# ChargeTap Action Plan & Handoff

## What we added (and why)

1. **SQLite persistence + restart recovery (`backend/src/fiber/charging/`)**
   - Moved `/api/charging` sessions and usernames from in-memory / `usernames.json` into SQLite (`DB_PATH`), and restored expiry/renewal/idle-close timers on startup.
   - **Why:** Backend restarts no longer wipe active sessions, friend sessions, or claimed usernames.

2. **3-node Router + Booth A + Booth B multi-hop support (`compose.yml`, `backend/`, `charging-simulator/`)**
   - Added `fiber-booth-a` (`8237`) and `fiber-booth-b` (`8247`) alongside the main `fiber-node` Router (`8227` RPC / `8228` P2P), plus `npm run fiber:setup-routes` to connect them and open public routing channels.
   - Updated `/api/charging` with `GET /api/charging/booths`, `boothId` on sessions, per-booth invoice creation/verification (while keeping channel open/close on the Router), and `payments[]` hash receipts.
   - Added a **Booth** selector, `?booth=booth-a` / `?booth=booth-b` QR query support, and a **Receipt** hash display to the Charge and Friend screens.
   - **Why:** Users open **one** channel with one balance to the Router and can pay both Booth A and Booth B via multi-hop routing, with verifiable payment hashes for judges.

3. **Bug fixes & hardening (`backend/`)**
   - Added `PUT` and `DELETE` to CORS `access-control-allow-methods` so username updates/deletes work cross-origin.
   - Wired `GET /health` to check the Router and all configured booth nodes.
   - Fixed early-stop and failed-session idle channel closure so locked channel funds still refund when no minute settled.
   - Fixed root `.gitignore` (`fiber-node/` -> `/fiber-node/`) because it was accidentally ignoring `charging-simulator/lib/fiber-node/`.

---

## What you need to do to get everything working

### 1. Push the missing frontend folder
`charging-simulator/lib/fiber-node/` (`FiberNodeProvider` and `walletSeed`) was ignored by the old `.gitignore` and is missing from git. Pull our changes first, then push that folder:

```sh
git pull
git add charging-simulator/lib/fiber-node
git commit -m "Add browser Fiber node provider and wallet seed"
git push
```

Then verify the frontend builds and passes tests:

```sh
cd charging-simulator
npm ci
npm run typecheck && npm run build && npm test
```

### 2. Start & configure the 3 Fiber testnet nodes
From the repo root:

```sh
cp .env.example .env   # set FIBER_SECRET_KEY_PASSWORD
# Put 3 separate throwaway testnet CKB keys (64 hex chars, no 0x, chmod 600) in:
#   fiber-node/ckb/key
#   fiber-booth-a/ckb/key
#   fiber-booth-b/ckb/key
npm run fiber:start
npm run fiber:status   # wait until all 3 are healthy
```

Edit `config.yml` inside each node folder (`fiber-node/`, `fiber-booth-a/`, `fiber-booth-b/`) under `fiber:`:
- On **all 3** nodes, set:
  ```yaml
  open_channel_auto_accept_min_ckb_funding_amount: 100000000
  ```
- On **`fiber-node/config.yml` (Router)** also set:
  ```yaml
  tlc_fee_proportional_millionths: 0
  ```
Restart the nodes:
```sh
docker compose restart
```

### 3. Fund the nodes & open routing channels
Run once to print the `ckt1...` addresses:
```sh
npm run fiber:setup-routes
```
Send testnet CKB from the faucet (**~500 CKB** to the Router, **~100 CKB** each to Booth A and Booth B), wait ~1 minute for confirmation, then run it again to open the public Router -> Booth A and Router -> Booth B channels:
```sh
npm run fiber:setup-routes
```

### 4. Run the backend and production frontend
Copy the env lines printed by `setup-router-channels.ts` into `backend/.env` (use your `wss://.../tcp/443/wss/p2p/<id>` tunnel URL for `FIBER_MERCHANT_P2P_ADDRESS` when testing from a phone), then start both:

```sh
# Terminal 1: Backend (port 4000)
cd backend
npm ci
npm run build && npm start
# Check http://127.0.0.1:4000/health -> should return 200 with ok: true

# Terminal 2: Frontend (port 3000 - must be production build for WASM)
cd charging-simulator
CHARGING_API_URL=http://127.0.0.1:4000 npm run build && npm run start
```

### 5. Final demo check
1. Fund the browser wallet (200+ testnet CKB).
2. Select **Booth A** -> Start -> verify channel opens, minute 1 settles, renewal runs, and **Receipt** hash appears -> tap **Stop**.
3. Select **Booth B** -> Start -> verify it pays from the **same open channel** (no second channel open) and shows Booth B's receipt hash.
4. Wait for idle channel close and confirm unused CKB returns to the wallet.
