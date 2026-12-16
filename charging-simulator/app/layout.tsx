import type { ReactNode } from "react";
import "./preview.css";

export const metadata = { title: "ChargeTap | Local simulator preview" };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
