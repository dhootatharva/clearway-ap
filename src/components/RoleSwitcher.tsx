"use client";

import { useRouter } from "next/navigation";

const ROLES = [
  ["clerk", "AP clerk"],
  ["buyer", "Buyer"],
  ["controller", "Controller"],
] as const;

export function RoleSwitcher({ role }: { role: string }) {
  const router = useRouter();
  return (
    <label className="flex items-center gap-2 text-sm text-muted">
      <span>Viewing as</span>
      <select
        className="rounded-md border border-line bg-white px-2 py-1 text-sm font-medium text-ink"
        value={role}
        onChange={(e) => {
          document.cookie = `role=${e.target.value}; path=/; max-age=31536000; samesite=lax`;
          router.refresh();
        }}
      >
        {ROLES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
