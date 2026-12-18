const ICON_PATHS = {
  bolt: "M14 2 3 14h8l-1 8 11-12h-8z",
  home: "M3 11 12 3l9 8v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  wallet: "M3 7a2 2 0 0 1 2-2h13v4M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2zM16 14.5h.01",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  copy: "M9 9h10v10H9zM5 15V5h10",
  chevron: "m9 6 6 6-6 6",
  back: "M15 6l-6 6 6 6",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  settings: "M4 6h16M9 4v4M4 12h16M15 10v4M4 18h16M7 16v4",
  check: "M5 12.5l4.5 4.5L19 7.5",
  cross: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  download: "M12 3v12m0 0-4-4m4 4 4-4M5 21h14",
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" fill={name === "bolt" ? "currentColor" : "none"}>
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}
