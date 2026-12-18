"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useFiberNode } from "../../lib/fiber-node/FiberNodeProvider";
import { useProfile } from "../../lib/profile/ProfileProvider";
import { useInstallPrompt } from "../../lib/pwa/useInstallPrompt";
import { Icon, type IconName } from "./Icon";

const TABS: Array<{ href: string; label: string; icon: IconName }> = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/charge", label: "Charge", icon: "bolt" },
  { href: "/wallet", label: "Wallet", icon: "wallet" },
  { href: "/settings", label: "Settings", icon: "settings" },
];

const MOBILE_ORDER = ["/", "/charge", "/wallet", "/settings"];

const NODE_STATUS_LABELS = { starting: "Starting wallet…", ready: "Wallet online", failed: "Wallet offline" } as const;

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { state } = useFiberNode();
  const { canInstall, install } = useInstallPrompt();
  const router = useRouter();
  const { sponsoredSessions } = useProfile();
  const announcedSponsoredSessions = useRef<Set<string> | null>(null);

  useEffect(() => {
    const live = sponsoredSessions.filter((session) => session.paidUntilEpochMs !== null && session.paidUntilEpochMs > Date.now() && !session.stopped);
    if (announcedSponsoredSessions.current === null) {
      announcedSponsoredSessions.current = new Set(live.map((session) => session.sessionId));
      return;
    }
    const fresh = live.find((session) => !announcedSponsoredSessions.current!.has(session.sessionId));
    live.forEach((session) => announcedSponsoredSessions.current!.add(session.sessionId));
    if (fresh && pathname !== "/charge") router.push("/charge");
  }, [sponsoredSessions, pathname, router]);

  const activeHref = TABS.find(({ href }) => (href === "/" ? pathname === "/" : pathname.startsWith(href)))?.href ?? "/";

  return (
    <div className="shell">
      <header className="masthead">
        <div className="wrap masthead-row">
          <Link href="/" className="brand" aria-label="ChargeTap home">
            <span className="brand-mark"><Icon name="bolt" size={18} /></span>
            ChargeTap
          </Link>
          <nav className="tabs" aria-label="Primary" style={{ "--i": MOBILE_ORDER.indexOf(activeHref) } as CSSProperties}>
            <span className="tabs-bar" aria-hidden="true" />
            <span className="tabs-cradle" aria-hidden="true" />
            <span className="knob" aria-hidden="true"><Icon name={TABS.find((tab) => tab.href === activeHref)!.icon} size={28} /></span>
            {TABS.map(({ href, label, icon }) => {
              const active = href === activeHref;
              return (
                <Link key={href} href={href} className="tab" aria-current={active ? "page" : undefined}>
                  <Icon name={icon} size={26} />
                  <span>{label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="masthead-actions">
            {canInstall && (
              <button type="button" className="pill-button" onClick={() => void install()}>
                <Icon name="download" size={16} />Install
              </button>
            )}
            <span className="node-status" data-phase={state.phase} role="status">{NODE_STATUS_LABELS[state.phase]}</span>
          </div>
        </div>
      </header>
      <main className="wrap">
        <div className="statusrow">
          {canInstall && (
            <button type="button" className="pill-button" aria-label="Install app" onClick={() => void install()}>
              <Icon name="download" size={14} />
            </button>
          )}
          <span className="node-status" data-phase={state.phase} role="status">{NODE_STATUS_LABELS[state.phase]}</span>
        </div>
        {children}
      </main>
    </div>
  );
}
