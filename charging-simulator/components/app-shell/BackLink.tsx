import Link from "next/link";
import { Icon } from "./Icon";

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="back-link"><Icon name="back" size={16} />{label}</Link>
  );
}
