"use client";

import { useCallback, useEffect, useState } from "react";
import { readChargingHistory, summarizeChargingUsage, type ChargingHistoryRecord } from "./history/chargingHistory";

export function useChargingHistory() {
  const [records, setRecords] = useState<ChargingHistoryRecord[]>([]);
  const reload = useCallback(() => setRecords(readChargingHistory(window.localStorage)), []);
  useEffect(reload, [reload]);
  return { records, usage: summarizeChargingUsage(records), reload };
}
