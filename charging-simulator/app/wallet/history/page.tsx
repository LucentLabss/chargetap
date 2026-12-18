"use client";

import { BackLink } from "../../../components/app-shell/BackLink";
import { FundingList } from "../../../components/history/FundingList";
import { useFundingHistory } from "../../../lib/useFundingHistory";

export default function FundingHistoryPage() {
  const { history } = useFundingHistory();
  return (
    <div className="stack">
      <div>
        <BackLink href="/wallet" label="Wallet" />
        <h1 className="sr-only">Funding history</h1>
      </div>
      <section className="card paper" aria-label="Funding history">
        {history.phase === "loading" && <p className="empty">Loading…</p>}
        {history.phase === "failed" && <p className="empty">{history.message}</p>}
        {history.phase === "loaded" && history.entries.length === 0 && <p className="empty">No deposits yet.</p>}
        {history.phase === "loaded" && history.entries.length > 0 && <FundingList entries={history.entries} />}
      </section>
    </div>
  );
}
