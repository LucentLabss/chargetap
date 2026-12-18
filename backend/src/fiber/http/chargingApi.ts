import { AppError } from "../../types.ts";
import { FiberNodeRpcError } from "../channel/jsonRpcClient.ts";
import type { StartSessionRequest } from "../charging/contract.ts";
import type { ChargingService, ChargingServiceHealth } from "../charging/chargingService.ts";
import { normalizeUsername } from "../charging/usernameDirectory.ts";
import {
  ChargingServiceError,
  InvalidChargingRequestError,
  SessionNotFoundError,
} from "../charging/errors.ts";

export const CHARGING_API_PATH_PREFIX = "/api/charging";
export const ACCOUNT_ID_HEADER = "x-chargetap-account-id";

export type ChargingApiRequest = {
  method: string;
  pathname: string;
  accountId: string | undefined;
  readJsonBody: () => Promise<Record<string, unknown>>;
};

export type ChargingApiResponse = {
  statusCode: number;
  body: unknown;
};

export type ChargingApi = {
  handle(request: ChargingApiRequest): Promise<ChargingApiResponse | null>;
  checkHealth(): Promise<ChargingServiceHealth>;
};

const BOOTHS_PATH = "/api/charging/booths";
const USERNAME_PATH = "/api/charging/username";
const USERNAME_LOOKUP_PATTERN = /^\/api\/charging\/usernames\/([^/]+)$/;
const SPONSORED_PATH = "/api/charging/sponsored";
const SPONSORED_STOP_PATTERN = /^\/api\/charging\/sponsored\/([^/]+)\/stop$/;
const FRIEND_SESSIONS_PATH = "/api/charging/friend-sessions";
const SESSIONS_COLLECTION_PATTERN = /^\/api\/charging\/sessions$/;
const SESSION_PATTERN = /^\/api\/charging\/sessions\/([^/]+)$/;
const SESSION_EXTENSION_PATTERN = /^\/api\/charging\/sessions\/([^/]+)\/extend$/;
const SESSION_STOP_PATTERN = /^\/api\/charging\/sessions\/([^/]+)\/stop$/;

function describeChargingFailureCode(failure: ChargingServiceError): string {
  if (failure instanceof InvalidChargingRequestError) return "INVALID_CHARGING_REQUEST";
  if (failure instanceof SessionNotFoundError) return "CHARGING_SESSION_NOT_FOUND";
  return "CHARGING_REQUEST_REJECTED";
}

function isUnreachableNodeFailure(failure: unknown): boolean {
  return failure instanceof FiberNodeRpcError || (failure instanceof TypeError && failure.message === "fetch failed");
}

function translateFailure(failure: unknown): unknown {
  if (failure instanceof ChargingServiceError) {
    return new AppError(failure.httpStatus, describeChargingFailureCode(failure), failure.message);
  }
  if (isUnreachableNodeFailure(failure)) {
    return new AppError(502, "FIBER_NODE_UNAVAILABLE", "The merchant Fiber node could not complete the request");
  }
  return failure;
}

export function createChargingApi(chargingService: ChargingService): ChargingApi {
  const { usernameDirectory } = chargingService;
  async function route(request: ChargingApiRequest): Promise<ChargingApiResponse | null> {
    const { method, pathname } = request;
    if (pathname === BOOTHS_PATH && method === "GET") {
      return { statusCode: 200, body: { booths: chargingService.listBooths() } };
    }
    const isChargingRoute =
      pathname === BOOTHS_PATH ||
      SESSIONS_COLLECTION_PATTERN.test(pathname) ||
      SESSION_PATTERN.test(pathname) ||
      SESSION_EXTENSION_PATTERN.test(pathname) ||
      SESSION_STOP_PATTERN.test(pathname) ||
      SPONSORED_STOP_PATTERN.test(pathname) ||
      pathname === USERNAME_PATH ||
      pathname === SPONSORED_PATH ||
      pathname === FRIEND_SESSIONS_PATH ||
      USERNAME_LOOKUP_PATTERN.test(pathname);
    if (!isChargingRoute) return null;

    const accountId = request.accountId;
    if (!accountId) throw new AppError(401, "ACCOUNT_REQUIRED", "Sign in to charge");

    if (pathname === USERNAME_PATH) {
      if (method === "GET") return { statusCode: 200, body: { username: usernameDirectory.findUsername(accountId) ?? null } };
      if (method === "PUT") {
        const body = await request.readJsonBody();
        return { statusCode: 200, body: { username: usernameDirectory.claim(accountId, normalizeUsername(body.username)) } };
      }
      if (method === "DELETE") {
        usernameDirectory.release(accountId);
        return { statusCode: 200, body: { username: null } };
      }
    }

    const lookupMatch = USERNAME_LOOKUP_PATTERN.exec(pathname);
    if (method === "GET" && lookupMatch) {
      const username = normalizeUsername(decodeURIComponent(lookupMatch[1]!));
      return { statusCode: 200, body: { username, exists: usernameDirectory.findAccountId(username) !== undefined } };
    }

    if (method === "GET" && pathname === FRIEND_SESSIONS_PATH) {
      return { statusCode: 200, body: { sessions: await chargingService.listFriendSessions(accountId) } };
    }

    if (method === "GET" && pathname === SPONSORED_PATH) {
      return { statusCode: 200, body: { sessions: await chargingService.listSponsoredSessions(accountId) } };
    }

    if (method === "POST" && SESSIONS_COLLECTION_PATTERN.test(pathname)) {
      const body = await request.readJsonBody();
      const view = await chargingService.startSession(accountId, body as StartSessionRequest);
      return { statusCode: 201, body: view };
    }

    const sessionMatch = SESSION_PATTERN.exec(pathname);
    if (method === "GET" && sessionMatch) {
      const view = await chargingService.readSession(accountId, decodeURIComponent(sessionMatch[1]!));
      return { statusCode: 200, body: view };
    }

    const extensionMatch = SESSION_EXTENSION_PATTERN.exec(pathname);
    if (method === "POST" && extensionMatch) {
      const view = await chargingService.extendSession(accountId, decodeURIComponent(extensionMatch[1]!));
      return { statusCode: 200, body: view };
    }

    const stopMatch = SESSION_STOP_PATTERN.exec(pathname);
    if (method === "POST" && stopMatch) {
      const { reason } = await request.readJsonBody();
      if (reason !== undefined && reason !== "battery-full") {
        throw new InvalidChargingRequestError("Invalid charging stop reason");
      }
      const view = await chargingService.stopSession(accountId, decodeURIComponent(stopMatch[1]!), reason);
      return { statusCode: 200, body: view };
    }

    const sponsoredStopMatch = SPONSORED_STOP_PATTERN.exec(pathname);
    if (method === "POST" && sponsoredStopMatch) {
      await chargingService.stopSponsoredSession(accountId, decodeURIComponent(sponsoredStopMatch[1]!));
      return { statusCode: 204, body: undefined };
    }

    throw new AppError(405, "METHOD_NOT_ALLOWED", `${method} is not supported on ${pathname}`);
  }

  return {
    async handle(request) {
      try {
        return await route(request);
      } catch (failure) {
        throw translateFailure(failure);
      }
    },
    checkHealth: () => chargingService.checkHealth(),
  };
}
