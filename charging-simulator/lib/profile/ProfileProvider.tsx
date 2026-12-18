"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useFiberNode } from "../fiber-node/FiberNodeProvider";
import { createProfileApi, type FriendSession, type ProfileApi, type SponsoredSession } from "./profileApi";

const CHARGING_SERVICE_BASE_PATH = "/api/charging";
const SPONSORED_POLL_INTERVAL_MS = 5_000;

type ProfileContextValue = {
  profileApi: ProfileApi | null;
  username: string | null;
  usernameLoaded: boolean;
  setUsername(username: string): Promise<void>;
  sponsoredSessions: SponsoredSession[];
  friendSessions: FriendSession[];
  refreshFriendSessions(): Promise<void>;
};

const ProfileContext = createContext<ProfileContextValue | null>(null);

export function ProfileProvider({ children }: { children: ReactNode }) {
  const { state } = useFiberNode();
  const accountId = state.phase === "ready" ? state.nodePublicKey : null;
  const profileApi = useMemo(
    () => (accountId ? createProfileApi({ basePath: CHARGING_SERVICE_BASE_PATH, accountId }) : null),
    [accountId],
  );
  const [username, setUsernameState] = useState<string | null>(null);
  const [usernameLoaded, setUsernameLoaded] = useState(false);
  const [sponsoredSessions, setSponsoredSessions] = useState<SponsoredSession[]>([]);
  const [friendSessions, setFriendSessions] = useState<FriendSession[]>([]);

  useEffect(() => {
    if (!profileApi) return;
    let cancelled = false;
    profileApi
      .readUsername()
      .then((stored) => { if (!cancelled) setUsernameState(stored); })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setUsernameLoaded(true); });
    return () => { cancelled = true; };
  }, [profileApi]);

  useEffect(() => {
    if (!profileApi) return;
    let cancelled = false;
    async function poll() {
      try {
        const [sponsored, friends] = await Promise.all([profileApi!.readSponsoredSessions(), profileApi!.readFriendSessions()]);
        if (!cancelled) {
          setSponsoredSessions(sponsored);
          setFriendSessions(friends);
        }
      } catch {
        return;
      }
    }
    void poll();
    const timer = setInterval(() => void poll(), SPONSORED_POLL_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [profileApi]);

  const refreshFriendSessions = useCallback(async () => {
    if (!profileApi) return;
    setFriendSessions(await profileApi.readFriendSessions());
  }, [profileApi]);

  const setUsername = useCallback(async (requested: string) => {
    if (!profileApi) throw new Error("Your wallet is still starting");
    setUsernameState(await profileApi.claimUsername(requested));
  }, [profileApi]);

  const value = useMemo(
    () => ({ profileApi, username, usernameLoaded, setUsername, sponsoredSessions, friendSessions, refreshFriendSessions }),
    [profileApi, username, usernameLoaded, setUsername, sponsoredSessions, friendSessions, refreshFriendSessions],
  );
  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile(): ProfileContextValue {
  const value = useContext(ProfileContext);
  if (!value) throw new Error("useProfile must be used inside ProfileProvider");
  return value;
}
