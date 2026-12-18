import type { SponsoredSessionView } from "@fiber/wallet";
import { ACCOUNT_ID_HEADER, ChargingServiceRequestError } from "../wallet-session/chargingServiceApi";

export type SponsoredSession = Omit<SponsoredSessionView, "boothId" | "boothLabel"> &
  Partial<Pick<SponsoredSessionView, "boothId" | "boothLabel">>;

export type FriendSession = {
  sessionId: string;
  boothId?: string;
  boothLabel?: string;
  beneficiaryUsername: string | null;
  assetId: string;
  mode: "fixed-time" | "continuous" | "tap-to-extend";
  paidMinutes: number;
  totalCharged: string;
  paidUntilEpochMs: number | null;
  stopped: boolean;
};

export type ProfileApi = {
  readUsername(): Promise<string | null>;
  claimUsername(username: string): Promise<string>;
  usernameExists(username: string): Promise<boolean>;
  readSponsoredSessions(): Promise<SponsoredSession[]>;
  stopSponsoredSession(sessionId: string): Promise<void>;
  readFriendSessions(): Promise<FriendSession[]>;
};

type ErrorBody = { error?: { message?: string } };

export function createProfileApi(options: { basePath: string; accountId: string }): ProfileApi {
  const { basePath, accountId } = options;

  async function request<Body>(path: string, init: RequestInit = {}): Promise<Body> {
    const response = await fetch(`${basePath}${path}`, {
      ...init,
      cache: "no-store",
      headers: { "content-type": "application/json", [ACCOUNT_ID_HEADER]: accountId },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new ChargingServiceRequestError(response.status, (body as ErrorBody).error?.message ?? `HTTP ${response.status}`);
    }
    return body as Body;
  }

  return {
    readUsername: async () => (await request<{ username: string | null }>("/username")).username,
    claimUsername: async (username) =>
      (await request<{ username: string }>("/username", { method: "PUT", body: JSON.stringify({ username }) })).username,
    usernameExists: async (username) =>
      (await request<{ exists: boolean }>(`/usernames/${encodeURIComponent(username)}`)).exists,
    readSponsoredSessions: async () => (await request<{ sessions: SponsoredSession[] }>("/sponsored")).sessions,
    stopSponsoredSession: (sessionId) => request<void>(`/sponsored/${encodeURIComponent(sessionId)}/stop`, { method: "POST" }),
    readFriendSessions: async () => (await request<{ sessions: FriendSession[] }>("/friend-sessions")).sessions,
  };
}
