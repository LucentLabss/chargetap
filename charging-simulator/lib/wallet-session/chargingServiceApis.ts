import type { ChargingService, ChargingServiceApi, ChargingSessionView } from "charging-app-api/core";

export const ACCOUNT_ID_HEADER = "x-chargetap-account-id";

export type PreviewableChargingServiceApi = ChargingServiceApi & {
  expirePaidTimeNow(sessionId: string): Promise<ChargingSessionView>;
};

export class ChargingServiceRequestError extends Error {
  readonly httpStatus: number;
  constructor(httpStatus: number, message: string) {
    super(message);
    this.name = "ChargingServiceRequestError";
    this.httpStatus = httpStatus;
  }
}

export function createHttpChargingServiceApi(options: { basePath: string; accountId: string }): ChargingServiceApi {
  const { basePath, accountId } = options;

  async function requestSession(path: string, init: RequestInit = {}): Promise<ChargingSessionView> {
    const response = await fetch(`${basePath}${path}`, {
      ...init,
      cache: "no-store",
      headers: { "content-type": "application/json", [ACCOUNT_ID_HEADER]: accountId },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ChargingServiceRequestError(response.status, body.message ?? `Charging service answered HTTP ${response.status}`);
    }
    return body as ChargingSessionView;
  }

  const sessionPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

  return {
    startSession: (request) => requestSession("/sessions", { method: "POST", body: JSON.stringify(request) }),
    readSession: (sessionId) => requestSession(sessionPath(sessionId)),
    extendSession: (sessionId) => requestSession(`${sessionPath(sessionId)}/extend`, { method: "POST" }),
    stopSession: (sessionId) => requestSession(`${sessionPath(sessionId)}/stop`, { method: "POST" }),
  };
}

export function createInProcessChargingServiceApi(
  service: ChargingService,
  accountId: string,
): PreviewableChargingServiceApi {
  return {
    startSession: (request) => service.startSession(accountId, request),
    readSession: (sessionId) => service.readSession(accountId, sessionId),
    extendSession: (sessionId) => service.extendSession(accountId, sessionId),
    stopSession: (sessionId) => service.stopSession(accountId, sessionId),
    expirePaidTimeNow: (sessionId) => service.expirePaidTimeNow(accountId, sessionId),
  };
}
