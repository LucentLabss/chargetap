# Deploying ChargeTap Backend to Fly.io (Single 1 GB Machine)

This setup runs the ChargeTap Node.js + SQLite backend alongside the 3 Fiber testnet nodes (**Router**, **Booth A**, and **Booth B**) on a single 1 GB Fly Machine with one persistent `/data` volume (`chargetap_data`).

## 1. Install `flyctl` and sign in

```sh
curl -L https://fly.io/install.sh | sh
fly auth login
```

## 2. Choose a unique app name and create the app + 1 GB volume

Pick a globally unique Fly app name (replace `chargetap-backend-yourname` in `backend/fly.toml` as well):

```sh
cd /home/abyahaya/ChargeTap/chargetap/backend
fly apps create chargetap-backend-yourname
fly volumes create chargetap_data --region fra --size 1 --app chargetap-backend-yourname
```

*(Change `ams` in both the command and `fly.toml` if you prefer another region.)*

## 3. Set required secrets

```sh
fly secrets set FIBER_SECRET_KEY_PASSWORD="$(openssl rand -hex 16)" --app chargetap-backend-yourname
```

Optional: if you want to reuse your existing funded throwaway testnet keys instead of generating fresh ones on Fly:
```sh
fly secrets set \
  FLY_ROUTER_CKB_KEY="<64-hex-char-key>" \
  FLY_BOOTH_A_CKB_KEY="<64-hex-char-key>" \
  FLY_BOOTH_B_CKB_KEY="<64-hex-char-key>" \
  --app chargetap-backend-yourname
```

## 4. Deploy (single Machine only for SQLite)

```sh
cd /home/abyahaya/ChargeTap/chargetap/backend
fly deploy --ha=false --app chargetap-backend-yourname
```

*(Wait ~45–60s for the 3 Fiber nodes and backend to start.)*

## 5. Fund the 3 nodes & open the public routing channels

Print the 3 `ckt1…` funding addresses from the Fly logs:

```sh
fly logs --app chargetap-backend-yourname | grep fundingAddress
```

Send testnet CKB from [faucet.nervos.org](https://faucet.nervos.org/) (**~500 CKB** to Router, **~100 CKB** each to Booth A and Booth B), wait ~1 minute for confirmation, then open the Router → Booth A and Router → Booth B channels over SSH:

```sh
fly ssh console --app chargetap-backend-yourname -C "node --experimental-strip-types /app/scripts/setup-router-channels.ts"
```

## 6. Verify health & build the frontend

```sh
curl -s https://chargetap-backend-yourname.fly.dev/health
curl -s https://chargetap-backend-yourname.fly.dev/api/charging/booths
```

Expected: `200 OK` with `ok: true` and both `booth-a` and `booth-b` reachable.

Pass this backend URL when building `charging-simulator` (for example on Vercel or any HTTPS host with COOP/COEP headers):

```env
CHARGING_API_URL=https://chargetap-backend-yourname.fly.dev
```
