# chargetap
Pay for phone charging by the minute. Use one balance across participating booths with Fiber Network

## Merchant Fiber node

`compose.yml` runs the merchant's Fiber node (`nervos/fiber:0.10.1`, testnet config bundled in the image).

1. Copy `.env.example` to `.env` and set `FIBER_SECRET_KEY_PASSWORD`.
2. Put the node's CKB private key (64 hex characters, no `0x`) in `fiber-node/ckb/key` with `chmod 600`. Fund its address from the [testnet faucet](https://faucet.nervos.org). Accepting UDT channels also needs CKB for the reserve.
3. `docker compose up -d`. The container turns healthy once `fnn-cli info` answers.

The JSON-RPC port is published on `127.0.0.1:8227` only. Fiber refuses a public RPC bind without Biscuit auth, so the node binds to a fixed private address inside the compose network (`172.28.0.10`). The P2P port `8228` is public so users' nodes can open channels to it. Announce the node's public address in `fiber-node/config.yml` (`fiber.announced_addrs`) and put the same multiaddr, including `/p2p/<peer id>`, in `FIBER_MERCHANT_P2P_ADDRESS`.

## Charging API

[charging-app-api](charging-app-api/README.md) is the Express server that quotes sessions, issues invoices on the merchant node, tracks `paidUntil` and closes idle channels. Start it after the node:

```sh
cd charging-app-api && npm ci && npm run dev
```

## Charging simulator

See [charging-simulator/README.md](charging-simulator/README.md) for the simulator and how Fiber payments are integrated.
