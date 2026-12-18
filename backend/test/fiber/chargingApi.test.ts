import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createHttpServer } from "../../src/http.ts";
import { ACCOUNT_ID_HEADER, createChargingApi } from "../../src/fiber/http/chargingApi.ts";
import { FAKE_WALLET_NODE_PUBLIC_KEY } from "../support/fakeFiberNetwork.ts";
import { ACCOUNT_ID, createChargingServiceHarness } from "../support/chargingServiceHarness.ts";

const harness = createChargingServiceHarness();
const unusedBoothService = {} as never;
let configuredServer: Server;
let unconfiguredServer: Server;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

let configuredBaseUrl = "";
let unconfiguredBaseUrl = "";

before(async () => {
  configuredServer = createHttpServer(unusedBoothService, { corsOrigin: "*" }, createChargingApi(harness.service));
  unconfiguredServer = createHttpServer(unusedBoothService, { corsOrigin: "*" }, null);
  configuredBaseUrl = await listen(configuredServer);
  unconfiguredBaseUrl = await listen(unconfiguredServer);
});

after(async () => {
  harness.service.dispose();
  await close(configuredServer);
  await close(unconfiguredServer);
});

const startRequest = {
  walletNodePublicKey: FAKE_WALLET_NODE_PUBLIC_KEY,
  mode: "tap-to-extend",
  requestedMinutes: 1,
  assetId: "ckb",
};

function post(baseUrl: string, path: string, body: unknown, accountId: string | null = ACCOUNT_ID) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(accountId ? { [ACCOUNT_ID_HEADER]: accountId } : {}) },
    body: JSON.stringify(body),
  });
}

test("starts a session and asks the wallet to open a channel", async () => {
  const response = await post(configuredBaseUrl, "/api/charging/sessions", startRequest);
  assert.equal(response.status, 201);
  const view = (await response.json()) as { sessionId: string; pendingAction: { type: string } };
  assert.equal(view.pendingAction.type, "open-channel");

  const readResponse = await fetch(`${configuredBaseUrl}/api/charging/sessions/${view.sessionId}`, {
    headers: { [ACCOUNT_ID_HEADER]: ACCOUNT_ID },
  });
  assert.equal(readResponse.status, 200);
  assert.equal(((await readResponse.json()) as { sessionId: string }).sessionId, view.sessionId);
});

test("stops a session", async () => {
  const started = (await (await post(configuredBaseUrl, "/api/charging/sessions", startRequest)).json()) as {
    sessionId: string;
  };
  const stopResponse = await post(configuredBaseUrl, `/api/charging/sessions/${started.sessionId}/stop`, {});
  assert.equal(stopResponse.status, 200);
  assert.equal(((await stopResponse.json()) as { stopped: boolean }).stopped, true);
});

test("requires an account", async () => {
  const response = await post(configuredBaseUrl, "/api/charging/sessions", startRequest, null);
  assert.equal(response.status, 401);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, "ACCOUNT_REQUIRED");
});

test("reports unknown sessions and invalid requests in the backend error format", async () => {
  const missing = await fetch(`${configuredBaseUrl}/api/charging/sessions/nope`, {
    headers: { [ACCOUNT_ID_HEADER]: ACCOUNT_ID },
  });
  assert.equal(missing.status, 404);
  assert.equal(((await missing.json()) as { error: { code: string } }).error.code, "CHARGING_SESSION_NOT_FOUND");

  const invalid = await post(configuredBaseUrl, "/api/charging/sessions", { ...startRequest, assetId: "doge" });
  assert.equal(invalid.status, 400);
  assert.equal(((await invalid.json()) as { error: { code: string } }).error.code, "INVALID_CHARGING_REQUEST");
});

test("refuses charging routes that do not exist", async () => {
  const response = await fetch(`${configuredBaseUrl}/api/charging/unknown`, {
    headers: { [ACCOUNT_ID_HEADER]: ACCOUNT_ID },
  });
  assert.equal(response.status, 404);
});

test("answers 503 when no merchant Fiber node is configured", async () => {
  const response = await post(unconfiguredBaseUrl, "/api/charging/sessions", startRequest);
  assert.equal(response.status, 503);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, "CHARGING_NOT_CONFIGURED");
});

test("allows the account header in cross-origin preflight requests", async () => {
  const response = await fetch(`${configuredBaseUrl}/api/charging/sessions`, { method: "OPTIONS" });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-headers") ?? "", /x-chargetap-account-id/);
});

function request(method: string, path: string, accountId: string, body?: unknown) {
  return fetch(`${configuredBaseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", [ACCOUNT_ID_HEADER]: accountId },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("claims usernames, rejects taken ones and lets a sponsor charge for a friend", async () => {
  const friendAccountId = "friend-account";
  assert.equal((await request("PUT", "/api/charging/username", friendAccountId, { username: "@Sam_Q" })).status, 200);
  const taken = await request("PUT", "/api/charging/username", ACCOUNT_ID, { username: "sam_q" });
  assert.equal(taken.status, 400);
  assert.equal((await request("PUT", "/api/charging/username", ACCOUNT_ID, { username: "alex" })).status, 200);
  assert.equal(((await (await request("GET", "/api/charging/username", ACCOUNT_ID)).json()) as { username: string }).username, "alex");

  const lookup = (await (await request("GET", "/api/charging/usernames/SAM_Q", ACCOUNT_ID)).json()) as { exists: boolean };
  assert.equal(lookup.exists, true);

  const unknown = await post(configuredBaseUrl, "/api/charging/sessions", { ...startRequest, beneficiaryUsername: "nobody_here" });
  assert.equal(unknown.status, 400);

  const started = await post(configuredBaseUrl, "/api/charging/sessions", { ...startRequest, beneficiaryUsername: "sam_q" });
  assert.equal(started.status, 201);
  const friendSession = (await started.json()) as { sessionId: string; beneficiaryUsername: string };
  assert.equal(friendSession.beneficiaryUsername, "sam_q");

  const sponsored = (await (await request("GET", "/api/charging/sponsored", friendAccountId)).json()) as {
    sessions: Array<{ sponsorUsername: string; pendingAction?: unknown }>;
  };
  assert.equal(sponsored.sessions.length >= 1, true);
  assert.equal(sponsored.sessions[0]!.sponsorUsername, "alex");
  assert.equal("pendingAction" in sponsored.sessions[0]!, false);

  const mine = (await (await request("GET", "/api/charging/friend-sessions", ACCOUNT_ID)).json()) as {
    sessions: Array<{ beneficiaryUsername: string }>;
  };
  assert.equal(mine.sessions.length >= 1, true);
  assert.equal(mine.sessions[0]!.beneficiaryUsername, "sam_q");

  const sponsoredStopPath = `/api/charging/sponsored/${friendSession.sessionId}/stop`;
  assert.equal((await post(configuredBaseUrl, sponsoredStopPath, {}, "unrelated-account")).status, 404);
  assert.equal((await post(configuredBaseUrl, sponsoredStopPath, {}, friendAccountId)).status, 204);
  const stopped = await request("GET", `/api/charging/sessions/${friendSession.sessionId}`, ACCOUNT_ID);
  assert.equal(((await stopped.json()) as { stopped: boolean }).stopped, true);
});
