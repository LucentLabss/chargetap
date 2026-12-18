import type { Page } from "playwright/test";

export type FakeFundingTransaction = {
  hash: string;
  receivedShannons: string;
  timestampMs: number;
  fromChannel?: boolean;
};

export type FiberFakeOptions = {
  ckbBalanceShannons: string;
  rusdBalanceBaseUnits: string;
  fundingTransactions: FakeFundingTransaction[];
  onboarded: boolean;
};

export const FIBER_FAKE_DEFAULTS: FiberFakeOptions = {
  ckbBalanceShannons: (1000n * 100_000_000n).toString(),
  rusdBalanceBaseUnits: "0",
  fundingTransactions: [],
  onboarded: true,
};

export const FAKE_CKB_RPC_URL = "http://ckb-rpc.test/rpc";
export const FAKE_DEPOSIT_ADDRESS_PREFIX = "ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq";

function fiberFakeScript(options: FiberFakeOptions) {
  if (options.onboarded) window.localStorage.setItem("chargetap.onboarded.v1", "true");
  const CKB_RPC_URL = "http://ckb-rpc.test/rpc";
  const SECP_LOCK = {
    code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
    hash_type: "type",
    args: "0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64",
  };
  const BASE_UNITS = 100_000_000n;
  const PAYMENT_SETTLEMENT_DELAY_MS = 2000;
  const EXTENSION_ALLOWANCE_MINUTES: Record<string, number> = { "fixed-time": 0, "tap-to-extend": 10, continuous: 30 };
  const ASSETS: Record<string, { pricePerMinute: bigint; reserve: bigint; minimumFunding: bigint }> = {
    ckb: { pricePerMinute: BASE_UNITS, reserve: 100n * BASE_UNITS, minimumFunding: 100n * BASE_UNITS },
    rusd: { pricePerMinute: BASE_UNITS / 100n, reserve: 0n, minimumFunding: 10n * BASE_UNITS },
  };
  const RUSD_TYPE_SCRIPT = {
    code_hash: "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a",
    hash_type: "type",
    args: "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b",
  };
  const MERCHANT = { publicKey: `03${"cd".repeat(32)}`, peerAddress: "/ip4/127.0.0.1/tcp/8228/p2p/QmFakeMerchant" };

  type Pending = { actionId: string; type: "open-channel" | "pay-invoice"; [key: string]: unknown };
  const BOOTHS = [
    { id: "booth-a", label: "Booth A · Main Campus", routed: true },
    { id: "booth-b", label: "Booth B · Bus Terminal", routed: true },
  ];

  type Receipt = {
    paymentHash: string;
    minutes: number;
    amount: string;
    settledAtEpochMs: number;
  };

  type Session = {
    id: string; boothId: string; mode: string; assetId: string; paidUntil: number | null; stopped: boolean;
    requestedMinutes: number; batteryMinutes?: number; failureMessage: string | null;
    queuedMinutes: number; invoiceHash: string | null; invoiceAmount: bigint; pending: Pending | null;
    paidMinutes: number; totalCharged: bigint; payments: Receipt[];
  };

  let ckbBalance = BigInt(options.ckbBalanceShannons);
  let rusdBalance = BigInt(options.rusdBalanceBaseUnits);
  let channelSpendable: bigint | null = null;
  let channelLocal = 0n;
  let channelAssetId = "ckb";
  let counter = 0;
  const sessions = new Map<string, Session>();
  const paymentStatuses = new Map<string, string>();
  const nextId = (prefix: string) => `${prefix}-${++counter}`;

  const beneficiaryBySession = new Map<string, string>();

  function viewOf(session: Session) {
    const phase = session.invoiceHash ? "awaiting-payment" : session.queuedMinutes > 0 ? "preparing" : "idle";
    const booth = BOOTHS.find((candidate) => candidate.id === session.boothId) ?? BOOTHS[0]!;
    return {
      sessionId: session.id,
      boothId: booth.id,
      boothLabel: booth.label,
      beneficiaryUsername: beneficiaryBySession.get(session.id) ?? null,
      mode: session.mode,
      assetId: session.assetId,
      phase,
      paidUntilEpochMs: session.paidUntil,
      paidMinutes: session.paidMinutes,
      totalCharged: session.totalCharged.toString(),
      stopped: session.stopped,
      channelPhase: channelSpendable === null ? (session.pending?.type === "open-channel" ? "opening" : "none") : "ready",
      channelSpendableBalance: channelSpendable === null ? null : channelSpendable.toString(),
      pendingAction: session.pending,
      failureMessage: session.failureMessage,
      payments: session.payments,
    };
  }

  function raiseInvoice(session: Session) {
    const hash = nextId("0xinvoice");
    session.invoiceHash = hash;
    session.invoiceAmount = ASSETS[session.assetId]!.pricePerMinute * BigInt(session.queuedMinutes);
    session.pending = { actionId: nextId("action"), type: "pay-invoice", invoiceAddress: hash };
  }

  function advance(session: Session) {
    if (session.pending?.type === "open-channel" && channelSpendable !== null) {
      session.pending = null;
      raiseInvoice(session);
    } else if (session.pending?.type === "pay-invoice" && paymentStatuses.get(session.invoiceHash!) === "Success") {
      channelSpendable = channelSpendable! - session.invoiceAmount;
      channelLocal -= session.invoiceAmount;
      session.payments.push({
        paymentHash: session.invoiceHash!,
        minutes: session.queuedMinutes,
        amount: session.invoiceAmount.toString(),
        settledAtEpochMs: Date.now(),
      });
      session.paidMinutes += session.queuedMinutes;
      session.totalCharged += session.invoiceAmount;
      session.paidUntil = Math.max(Date.now(), session.paidUntil ?? 0) + session.queuedMinutes * 60_000;
      session.queuedMinutes = 0;
      session.invoiceHash = null;
      session.pending = null;
    }
    if (!session.stopped && !session.failureMessage && !session.pending && session.mode !== "tap-to-extend" &&
      session.paidUntil !== null && session.paidUntil > Date.now() && session.paidUntil - Date.now() <= 15_000 &&
      (session.mode === "continuous" || session.paidMinutes < session.requestedMinutes) &&
      session.paidMinutes < (session.batteryMinutes ?? Infinity)) {
      if ((channelSpendable ?? 0n) >= ASSETS[session.assetId]!.pricePerMinute) {
        session.queuedMinutes = 1;
        raiseInvoice(session);
      } else {
        session.failureMessage = "The channel balance is too low for more charging time";
      }
    }
  }

  function startSession(body: { boothId?: string; mode: string; requestedMinutes: number; batteryMinutes?: number; assetId: string }) {
    const asset = ASSETS[body.assetId]!;
    const initialMinutes = body.mode === "tap-to-extend" ? body.requestedMinutes : 1;
    const initialCharge = asset.pricePerMinute * BigInt(initialMinutes);
    const depositMinutes = Math.min(body.requestedMinutes + EXTENSION_ALLOWANCE_MINUTES[body.mode]!, body.batteryMinutes ?? Infinity);
    const deposit = asset.pricePerMinute * BigInt(depositMinutes);
    const funding = deposit + asset.reserve > asset.minimumFunding ? deposit + asset.reserve : asset.minimumFunding;
    const boothId = BOOTHS.some((candidate) => candidate.id === body.boothId) ? body.boothId! : BOOTHS[0]!.id;
    const session: Session = {
      id: nextId("session"), boothId, mode: body.mode, assetId: body.assetId, paidUntil: null, stopped: false,
      requestedMinutes: body.requestedMinutes, batteryMinutes: body.batteryMinutes, failureMessage: null,
      queuedMinutes: initialMinutes, invoiceHash: null, invoiceAmount: 0n, pending: null,
      paidMinutes: 0, totalCharged: 0n, payments: [],
    };
    sessions.set(session.id, session);
    if (channelSpendable !== null && channelSpendable >= initialCharge) raiseInvoice(session);
    else {
      session.pending = {
        actionId: nextId("action"), type: "open-channel", merchant: MERCHANT, assetId: body.assetId, fundingAmount: funding.toString(),
      };
    }
    return session;
  }

  function respondJson(body: unknown, status = 200): Response {
    const serializedBody = JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(serializedBody) } as Response;
  }

  function callFakeWalletNode(method: string, parameters: any): unknown {
    switch (method) {
      case "node_info":
        return { pubkey: `02${"ab".repeat(32)}`, default_funding_lock_script: SECP_LOCK };
      case "list_peers":
        return { peers: [] };
      case "connect_peer":
        return null;
      case "list_channels":
        return {
          channels: channelSpendable === null ? [] : [{
            channel_id: "0xchannel", pubkey: MERCHANT.publicKey, state: { state_name: "ChannelReady" },
            local_balance: `0x${channelLocal.toString(16)}`, remote_balance: "0x0",
            ...(channelAssetId === "rusd" ? { funding_udt_type_script: RUSD_TYPE_SCRIPT } : {}),
          }],
        };
      case "open_channel": {
        const isRusd = Boolean(parameters.funding_udt_type_script);
        const funding = BigInt(parameters.funding_amount);
        const asset = ASSETS[isRusd ? "rusd" : "ckb"]!;
        if (isRusd) rusdBalance -= funding;
        else ckbBalance -= funding;
        channelAssetId = isRusd ? "rusd" : "ckb";
        channelSpendable = funding - asset.reserve;
        channelLocal = funding;
        return { temporary_channel_id: "0xtemporary" };
      }
      case "send_payment": {
        const hash = parameters.invoice as string;
        paymentStatuses.set(hash, "Inflight");
        setTimeout(() => paymentStatuses.set(hash, "Success"), PAYMENT_SETTLEMENT_DELAY_MS);
        return { payment_hash: hash, status: "Created" };
      }
      case "get_payment":
        return { payment_hash: parameters.payment_hash, status: paymentStatuses.get(parameters.payment_hash) ?? "Failed" };
      default:
        throw new Error(`The fake wallet node does not implement ${method}`);
    }
  }

  function toLittleEndianUdtData(amount: bigint): string {
    const bytes = amount.toString(16).padStart(32, "0").match(/../g)!.reverse();
    return `0x${bytes.join("")}`;
  }

  const OUTSIDE_LOCK = { code_hash: SECP_LOCK.code_hash, hash_type: "type", args: "0xdddd" };
  const CHANNEL_LOCK = { code_hash: "0x5555", hash_type: "type", args: "0xeeee" };

  function callFakeChain(method: string, parameters: unknown[]): unknown {
    if (method === "get_cells_capacity") return { capacity: `0x${ckbBalance.toString(16)}` };
    if (method === "get_cells") return { objects: [{ output_data: toLittleEndianUdtData(rusdBalance) }], last_cursor: "0x" };
    if (method === "get_transactions") {
      return { objects: options.fundingTransactions.map((funding) => ({ tx_hash: funding.hash })) };
    }
    if (method === "get_transaction") {
      const hash = parameters[0] as string;
      const funding = options.fundingTransactions.find((candidate) => candidate.hash === hash);
      if (funding) {
        return {
          transaction: {
            inputs: [{ previous_output: { tx_hash: `${hash}-source`, index: "0x0" } }],
            outputs: [{ capacity: `0x${BigInt(funding.receivedShannons).toString(16)}`, lock: SECP_LOCK, type: null }],
            outputs_data: ["0x"],
          },
          tx_status: { status: "committed", block_hash: `0xblock-${hash}` },
        };
      }
      const sourceOwner = options.fundingTransactions.find((candidate) => `${candidate.hash}-source` === hash);
      return {
        transaction: {
          inputs: [],
          outputs: [{ capacity: "0x1", lock: sourceOwner?.fromChannel ? CHANNEL_LOCK : OUTSIDE_LOCK, type: null }],
          outputs_data: ["0x"],
        },
        tx_status: { status: "committed", block_hash: null },
      };
    }
    if (method === "get_header") {
      const hash = (parameters[0] as string).replace("0xblock-", "");
      const funding = options.fundingTransactions.find((candidate) => candidate.hash === hash);
      return { timestamp: `0x${BigInt(funding?.timestampMs ?? 0).toString(16)}` };
    }
    throw new Error(`The fake CKB node does not implement ${method}`);
  }

  const usernames = new Map<string, string>();
  const takenUsernames = new Set(["taken_name", "sam_q"]);
  const sponsoredSessions: unknown[] = [];

  function handleChargingApi(method: string, pathname: string, body: any) {
    if (pathname === "/api/charging/booths") return respondJson({ booths: BOOTHS });
    if (pathname === "/api/charging/username") {
      if (method === "PUT") {
        const requested = String(body.username).replace(/^@/, "").toLowerCase();
        if (takenUsernames.has(requested) && usernames.get("me") !== requested) {
          return respondJson({ error: { code: "INVALID_CHARGING_REQUEST", message: "That username is taken" } }, 400);
        }
        usernames.set("me", requested);
        return respondJson({ username: requested });
      }
      return respondJson({ username: usernames.get("me") ?? null });
    }
    if (pathname === "/api/charging/sponsored") return respondJson({ sessions: sponsoredSessions });
    const lookup = /^\/api\/charging\/usernames\/([^/]+)$/.exec(pathname);
    if (lookup) return respondJson({ username: lookup[1], exists: takenUsernames.has(decodeURIComponent(lookup[1]!)) });
    const sessionMatch = /^\/api\/charging\/sessions\/([^/]+)(\/extend|\/stop)?$/.exec(pathname);
    if (method === "POST" && pathname === "/api/charging/sessions") {
      const started = startSession(body);
      if (body.beneficiaryUsername) beneficiaryBySession.set(started.id, String(body.beneficiaryUsername).replace(/^@/, "").toLowerCase());
      return respondJson(viewOf(started), 201);
    }
    if (pathname === "/api/charging/friend-sessions") {
      return respondJson({
        sessions: [...sessions.values()].filter((candidate) => beneficiaryBySession.has(candidate.id)).map((candidate) => {
          const booth = BOOTHS.find((b) => b.id === candidate.boothId) ?? BOOTHS[0]!;
          return {
            sessionId: candidate.id,
            boothId: booth.id,
            boothLabel: booth.label,
            beneficiaryUsername: beneficiaryBySession.get(candidate.id),
            assetId: candidate.assetId,
            mode: candidate.mode,
            paidMinutes: candidate.paidMinutes,
            totalCharged: candidate.totalCharged.toString(),
            paidUntilEpochMs: candidate.paidUntil,
            stopped: candidate.stopped,
          };
        }),
      });
    }
    const session = sessionMatch ? sessions.get(sessionMatch[1]!) : undefined;
    if (!session) return respondJson({ error: { code: "CHARGING_SESSION_NOT_FOUND", message: "Charging session not found" } }, 404);
    if (sessionMatch![2] === "/stop") {
      session.stopped = true;
      session.queuedMinutes = 0;
      session.pending = null;
      session.invoiceHash = null;
      if (session.paidUntil !== null && (session.mode === "continuous" || body.reason === "battery-full")) {
        session.paidUntil = Math.min(session.paidUntil, Date.now());
      }
    }
    else if (sessionMatch![2] === "/extend") {
      if (session.mode === "tap-to-extend" && !session.stopped && !session.pending && session.queuedMinutes === 0) {
        session.queuedMinutes = 1;
        raiseInvoice(session);
      }
    } else advance(session);
    return respondJson(viewOf(session));
  }

  window.chargetapFiberRpcOverride = {
    call: async (method: string, parameters?: object) => callFakeWalletNode(method, parameters ?? {}) as any,
    callWithPositionalParameters: async (method: string, parameters: unknown[]) => callFakeWalletNode(method, parameters) as any,
  };

  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" && init.body !== "" ? JSON.parse(init.body) : {};
    if (url.pathname.startsWith("/api/charging/")) return handleChargingApi(method, url.pathname, body);
    if (url.href === CKB_RPC_URL) {
      try {
        const parameters = Array.isArray(body.params) ? body.params : [];
        const result = callFakeChain(body.method, body.method === "get_cells_capacity" ? parameters : parameters);
        return respondJson({ jsonrpc: "2.0", id: body.id, result });
      } catch (failure) {
        return respondJson({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: String(failure) } });
      }
    }
    return originalFetch(input, init);
  };
}

export async function installFiberFake(page: Page, overrides: Partial<FiberFakeOptions> = {}): Promise<void> {
  await page.addInitScript(fiberFakeScript, { ...FIBER_FAKE_DEFAULTS, ...overrides });
}
