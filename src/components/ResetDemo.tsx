"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ResetDemo() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="rounded-md border border-line bg-white px-3 py-1.5 text-sm font-medium text-muted hover:text-ink disabled:opacity-60"
      onClick={async () => {
        if (!window.confirm("Reset the demo? This removes every processed invoice and upload, and restores the starting purchase orders, policy and sample history.")) return;
        setBusy(true);
        await fetch("/api/demo/reset", { method: "POST" });
        setBusy(false);
        router.refresh();
      }}
    >
      {busy ? "Resetting…" : "Reset demo data"}
    </button>
  );
}
