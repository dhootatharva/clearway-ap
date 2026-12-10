"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/", "Inbox"],
  ["/dashboard", "Dashboard"],
  ["/accuracy", "Accuracy"],
  ["/policy", "Policy"],
  ["/reference", "Reference data"],
] as const;

export function Nav() {
  const path = usePathname();
  return (
    <nav className="flex items-center gap-1" aria-label="Main">
      {LINKS.map(([href, label]) => {
        const active = href === "/" ? path === "/" || path.startsWith("/runs") : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm font-medium ${active ? "bg-info-wash text-brand" : "text-muted hover:bg-wash hover:text-ink"}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
