"use client";

import { BackLink } from "../../../components/app-shell/BackLink";
import { ChargingList } from "../../../components/history/ChargingList";
import { useChargingHistory } from "../../../lib/useChargingHistory";

export default function ChargingHistoryPage() {
  const { records } = useChargingHistory();
  return (
    <div className="stack">
      <div>
        <BackLink href="/" label="Home" />
        <h1 className="sr-only">Charging history</h1>
      </div>
      <section className="card paper" aria-label="Charging history">
        {records.length === 0 ? <p className="empty">No charging sessions yet.</p> : <ChargingList records={records} />}
      </section>
    </div>
  );
}
