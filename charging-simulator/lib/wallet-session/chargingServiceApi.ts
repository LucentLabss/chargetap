import type { ChargingBoothView, ChargingServiceApi, ChargingSessionView } from "@fiber/wallet";

const DEFAULT_BOOTHS: ChargingBoothView[] = [{ id: "booth-a", label: "Booth A", routed: false }];

export async function fetchChargingBooths(basePath: string): Promise<ChargingBoothView[]> {
  try {
    const response = await fetch(`${basePath}/booths`, { cache: "no-store" });
    if (!response.ok) return DEFAULT_BOOTHS;
    const body = (await response.json()) as { booths?: ChargingBoothView[] };
    return Array.isArray(body.booths) && body.booths.length > 0 ? body.booths : DEFAULT_BOOTHS;
  } catch {
    return DEFAULT_BOOTHS;
  }
}

export const ACCOUNT_ID_HEADER = "x-chargetap-account-id";

export class ChargingServiceRequestError extends Error {
  readonly httpStatus: number;
  constructor(httpStatus: number, message: string) {
    super(message);
    this.name = "ChargingServiceRequestError";
    this.httpStatus = httpStatus;
  }
}

type ErrorBody = { error?: { message?: string } };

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
      const message = (body as ErrorBody).error?.message ?? `Charging service answered HTTP ${response.status}`;
      throw new ChargingServiceRequestError(response.status, message);
    }
    return body as ChargingSessionView;
  }

  const sessionPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

  return {
    startSession: (request) => requestSession("/sessions", { method: "POST", body: JSON.stringify(request) }),
    readSession: (sessionId) => requestSession(sessionPath(sessionId)),
    extendSession: (sessionId) => requestSession(`${sessionPath(sessionId)}/extend`, { method: "POST", body: "{}" }),
    stopSession: (sessionId, reason) => requestSession(`${sessionPath(sessionId)}/stop`, {
      method: "POST", body: JSON.stringify({ reason }),
    }),
  };
}
