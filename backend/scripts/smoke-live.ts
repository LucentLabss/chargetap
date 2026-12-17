/**
 * End-to-end smoke check script that exercises Booth A renewal, Stop, and Booth B payment against a running live-mode backend.
 */
import crypto from "node:crypto";

const BASE_URL = (process.env.CHARGETAP_API_URL || "http://127.0.0.1:4000").replace(/\/$/, "");
const BOOTH_A_ID = process.env.BOOTH_A_ID || "booth-a";
const BOOTH_B_ID = process.env.BOOTH_B_ID || "booth-b";

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(data)}`);
  }
  return data as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface SessionResponse {
  id: string;
  portId: string;
  status: string;
  portOn: boolean;
  paidUntil: string | null;
  totalSpentShannons: string;
  paymentError: string | null;
  payments: Array<{
    sequenceNo: number;
    kind: string;
    paymentHash: string;
    state: string;
    payerStatus: string | null;
    boothStatus: string | null;
    feeShannons: string | null;
  }>;
}

interface PortResponse {
  id: string;
  pricePerMinuteShannons: string;
  maxFeeShannons: string;
  available: boolean;
}

async function pollUntil(
  sessionId: string,
  predicate: (session: SessionResponse) => boolean,
  timeoutMs: number,
): Promise<SessionResponse> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const session = await requestJson<SessionResponse>(`/api/sessions/${sessionId}`);
    if (predicate(session)) return session;
    if (session.status === "failed") {
      throw new Error(`Session ${sessionId} failed: ${session.paymentError}`);
    }
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for session ${sessionId}`);
}

async function main(): Promise<void> {
  console.log(`Checking backend health at ${BASE_URL}/health...`);
  const health = await requestJson<{ ok: boolean; fiberMode: string; nodes: unknown[] }>("/health");
  console.log("Health:", JSON.stringify(health));
  if (!health.ok) {
    throw new Error("Backend reports one or more Fiber nodes unreachable");
  }

  const boothA = await requestJson<PortResponse>(`/api/ports/${BOOTH_A_ID}`);
  const limitA =
    (BigInt(boothA.pricePerMinuteShannons) + BigInt(boothA.maxFeeShannons)) * 3n;

  console.log(`\n1) Starting continuous session on ${BOOTH_A_ID}...`);
  const sessionA1 = await requestJson<SessionResponse>("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      portId: BOOTH_A_ID,
      spendingLimitShannons: limitA.toString(),
      startKey: `smoke-a-${crypto.randomUUID()}`,
      mode: "continuous",
    }),
  });

  const settledA1 = await pollUntil(
    sessionA1.id,
    (s) => s.status === "charging" && s.payments.some((p) => p.state === "confirmed"),
    30_000,
  );
  console.log("Booth A minute 1 settled:", JSON.stringify(settledA1.payments, null, 2));

  console.log("\n2) Waiting for Booth A automatic renewal (minute 2)...");
  const renewedA = await pollUntil(
    sessionA1.id,
    (s) => s.payments.filter((p) => p.state === "confirmed").length >= 2,
    90_000,
  );
  console.log("Booth A renewal settled:", JSON.stringify(renewedA.payments, null, 2));

  console.log(`\n3) Stopping Booth A session ${sessionA1.id}...`);
  const stoppedA = await requestJson<SessionResponse>(`/api/sessions/${sessionA1.id}/stop`, {
    method: "POST",
  });
  console.log("Booth A stopped:", { status: stoppedA.status, paidUntil: stoppedA.paidUntil });

  const boothB = await requestJson<PortResponse>(`/api/ports/${BOOTH_B_ID}`);
  const limitB =
    (BigInt(boothB.pricePerMinuteShannons) + BigInt(boothB.maxFeeShannons)) * 2n;

  console.log(`\n4) Starting paid minute on ${BOOTH_B_ID} from the same payer...`);
  const sessionB1 = await requestJson<SessionResponse>("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      portId: BOOTH_B_ID,
      spendingLimitShannons: limitB.toString(),
      startKey: `smoke-b-${crypto.randomUUID()}`,
      mode: "fixed-time",
      initialMinutes: 1,
    }),
  });

  const settledB = await pollUntil(
    sessionB1.id,
    (s) => s.status === "charging" && s.payments.some((p) => p.state === "confirmed"),
    30_000,
  );
  console.log("Booth B minute 1 settled:", JSON.stringify(settledB.payments, null, 2));
  console.log("\nLive Fiber multi-booth smoke check PASSED.");
}

main().catch((err) => {
  console.error("Smoke check failed:", err);
  process.exit(1);
});
