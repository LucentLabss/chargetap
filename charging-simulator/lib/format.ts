const dateTimeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function formatDateTime(epochMs: number): string {
  return dateTimeFormat.format(new Date(epochMs));
}

export function formatMinutes(minutes: number): string {
  return minutes === 1 ? "1 min" : `${minutes} min`;
}

export const MODE_LABELS: Record<string, string> = {
  "fixed-time": "Fixed-time",
  continuous: "Continuous",
  "tap-to-extend": "Tap-to-extend",
};

export function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
