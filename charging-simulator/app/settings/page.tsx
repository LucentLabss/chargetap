"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AUTO_LOCK_MINUTES, useAppLock } from "../../components/app-lock/AppLockGate";
import { Icon } from "../../components/app-shell/Icon";
import { PASSCODE_LENGTH, isValidPasscode } from "../../lib/app-lock/passcode";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { useProfile } from "../../lib/profile/ProfileProvider";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

function ProfileCard() {
  const { username, usernameLoaded, setUsername, profileApi } = useProfile();
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (username) setDraft(username); }, [username]);

  const normalized = draft.trim().replace(/^@/, "").toLowerCase();
  const valid = USERNAME_PATTERN.test(normalized);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await setUsername(normalized);
      setMessage({ tone: "ok", text: "Username saved" });
    } catch (failure) {
      setMessage({ tone: "error", text: failure instanceof Error ? failure.message : "Could not save the username" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-label="Profile">
      <div className="card-header"><h2>Profile</h2></div>
      <p className="caption">Friends use your username to pay for your charging. Use 3 to 20 letters, digits or underscores.</p>
      <form className="inline-form" onSubmit={(event) => void save(event)}>
        <label className="field">
          Username
          <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="yourname"
            autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={!profileApi || !usernameLoaded} />
        </label>
        <button type="submit" className="primary" disabled={!valid || saving || normalized === username}>Save</button>
      </form>
      {message && <p className={message.tone === "error" ? "failure" : "caption"} role={message.tone === "error" ? "alert" : "status"} style={{ marginTop: 10 }}>{message.text}</p>}
    </section>
  );
}

type PasscodeMode = "idle" | "set" | "change" | "disable";

function PasscodeField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      {label}
      <input value={value} inputMode="numeric" pattern="[0-9]*" maxLength={PASSCODE_LENGTH} type="password" autoComplete="off"
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))} placeholder={`${PASSCODE_LENGTH} digits`} />
    </label>
  );
}

function SecurityCard() {
  const { passcodeEnabled, enablePasscode, changePasscode, disablePasscode, lock } = useAppLock();
  const [mode, setMode] = useState<PasscodeMode>("idle");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  function close() {
    setMode("idle");
    setCurrent("");
    setNext("");
    setConfirmation("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    if (mode === "set" || mode === "change") {
      if (!isValidPasscode(next)) return setMessage({ tone: "error", text: `The passcode must be ${PASSCODE_LENGTH} digits` });
      if (next !== confirmation) return setMessage({ tone: "error", text: "The passcodes do not match" });
    }
    if (mode === "set") {
      await enablePasscode(next);
      setMessage({ tone: "ok", text: "Passcode turned on" });
    } else if (mode === "change") {
      if (!(await changePasscode(current, next))) return setMessage({ tone: "error", text: "The current passcode is incorrect" });
      setMessage({ tone: "ok", text: "Passcode changed" });
    } else if (mode === "disable") {
      if (!(await disablePasscode(current))) return setMessage({ tone: "error", text: "The passcode is incorrect" });
      setMessage({ tone: "ok", text: "Passcode turned off" });
    }
    close();
  }

  return (
    <section className="card" aria-label="Security">
      <div className="card-header"><h2>Security</h2><span className="badge">{passcodeEnabled ? "Passcode on" : "Passcode off"}</span></div>
      <p className="caption">
        A passcode locks ChargeTap when opened or after {AUTO_LOCK_MINUTES} minutes in the background.
        It keeps people with your phone out of the app. It does not encrypt the wallet, so keep your recovery key private.
      </p>
      {mode === "idle" && (
        <div className="actions" style={{ marginTop: 16 }}>
          {!passcodeEnabled && <button type="button" className="secondary" onClick={() => setMode("set")}>Turn on passcode</button>}
          {passcodeEnabled && (
            <>
              <button type="button" className="secondary" onClick={() => setMode("change")}>Change passcode</button>
              <button type="button" className="secondary" onClick={() => setMode("disable")}>Turn off</button>
              <button type="button" className="secondary" onClick={lock}>Lock now</button>
            </>
          )}
        </div>
      )}
      {mode !== "idle" && (
        <form className="stack" style={{ marginTop: 16, gap: 12 }} onSubmit={(event) => void submit(event)}>
          {(mode === "change" || mode === "disable") && <PasscodeField label="Current passcode" value={current} onChange={setCurrent} />}
          {(mode === "set" || mode === "change") && (
            <>
              <PasscodeField label="New passcode" value={next} onChange={setNext} />
              <PasscodeField label="Confirm new passcode" value={confirmation} onChange={setConfirmation} />
            </>
          )}
          <div className="actions">
            <button type="submit" className="primary">{mode === "disable" ? "Turn off passcode" : "Save passcode"}</button>
            <button type="button" className="secondary" onClick={close}>Cancel</button>
          </div>
        </form>
      )}
      {message && <p className={message.tone === "error" ? "failure" : "caption"} role={message.tone === "error" ? "alert" : "status"} style={{ marginTop: 10 }}>{message.text}</p>}
    </section>
  );
}

function WalletCard() {
  const { state } = useFiberNode();
  return (
    <section className="card" aria-label="Wallet settings">
      <div className="card-header"><h2>Wallet</h2></div>
      {state.phase === "ready" && (
        <p className="caption">Node ID <code>{state.nodePublicKey.slice(0, 12)}…{state.nodePublicKey.slice(-8)}</code></p>
      )}
      <Link href="/settings/recovery" className="linkrow" style={{ marginTop: 8 }}>
        <span>Recovery key<small>Back up or restore your wallet</small></span>
        <Icon name="chevron" size={18} />
      </Link>
    </section>
  );
}

export default function Settings() {
  return (
    <div className="stack">
      <div>
        <h1 className="sr-only">Settings</h1>
      </div>
      <ProfileCard />
      <SecurityCard />
      <WalletCard />
    </div>
  );
}
