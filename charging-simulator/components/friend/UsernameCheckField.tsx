"use client";

import { useEffect, useState } from "react";
import { Icon } from "../app-shell/Icon";
import { useProfile } from "../../lib/profile/ProfileProvider";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
const LOOKUP_DEBOUNCE_MS = 120;

const lookupCache = new Map<string, { exists: boolean; at: number }>();
const LOOKUP_CACHE_TTL_MS = 15_000;

export type UsernameCheck = "empty" | "malformed" | "checking" | "valid" | "invalid" | "unreachable";

export function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

export function useUsernameCheck(value: string): UsernameCheck {
  const { profileApi } = useProfile();
  const handle = normalizeHandle(value);
  const [result, setResult] = useState<{ handle: string; exists: boolean } | "unreachable" | null>(null);

  useEffect(() => {
    if (!profileApi || !USERNAME_PATTERN.test(handle)) return;
    let cancelled = false;
    const cached = lookupCache.get(handle);
    if (cached && Date.now() - cached.at < LOOKUP_CACHE_TTL_MS) {
      queueMicrotask(() => { if (!cancelled) setResult({ handle, exists: cached.exists }); });
      return () => { cancelled = true; };
    }
    const timer = setTimeout(() => {
      profileApi
        .usernameExists(handle)
        .then((exists) => {
          lookupCache.set(handle, { exists, at: Date.now() });
          if (!cancelled) setResult({ handle, exists });
        })
        .catch(() => { if (!cancelled) setResult("unreachable"); });
    }, LOOKUP_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [profileApi, handle]);

  if (handle === "") return "empty";
  if (!USERNAME_PATTERN.test(handle)) return "malformed";
  if (result === "unreachable") return "unreachable";
  if (result === null || result.handle !== handle) return "checking";
  return result.exists ? "valid" : "invalid";
}

export type UsernameCheckMode = "find" | "claim";

export function isUsernameUsable(check: UsernameCheck, mode: UsernameCheckMode): boolean {
  return mode === "find" ? check === "valid" : check === "invalid";
}

const CLAIM_MESSAGES: Partial<Record<UsernameCheck, string>> = {
  valid: "That username is taken",
  invalid: "Username is available",
};

const MESSAGES: Record<UsernameCheck, string> = {
  empty: "",
  malformed: "Usernames use 3 to 20 letters, digits or underscores",
  checking: "Checking…",
  valid: "Username found",
  invalid: "No user has that username",
  unreachable: "Could not reach the server to check this username",
};

export function UsernameCheckField(props: {
  value: string;
  onChange: (value: string) => void;
  check: UsernameCheck;
  disabled?: boolean;
  mode?: UsernameCheckMode;
  label?: string;
}) {
  const { check } = props;
  const mode = props.mode ?? "find";
  const usable = isUsernameUsable(check, mode);
  const bad = check === "malformed" || (check === "valid" || check === "invalid") && !usable;
  const icon = usable ? "valid" : bad ? "invalid" : check === "checking" ? "checking" : null;
  const message = mode === "claim" ? (CLAIM_MESSAGES[check] ?? MESSAGES[check]) : MESSAGES[check];
  const dataState = mode === "claim" && (check === "valid" || check === "invalid") ? (usable ? "available" : "taken") : check;
  return (
    <div className="mode">
      <label htmlFor="friend-username">{props.label ?? "Friend's username"}</label>
      <span className="field-status">
        <input id="friend-username" value={props.value} disabled={props.disabled} placeholder="@username" autoComplete="off"
          autoCapitalize="none" spellCheck={false} aria-invalid={bad}
          onChange={(event) => props.onChange(event.target.value)} />
        {icon && (
          <span className="status-icon" data-state={icon} aria-hidden="true">
            {icon === "valid" && <Icon name="check" size={14} />}
            {icon === "invalid" && <Icon name="cross" size={14} />}
          </span>
        )}
      </span>
      <span className="caption" role="status" data-testid="username-check" data-state={dataState} style={{ minHeight: 20 }}>{message}</span>
    </div>
  );
}
