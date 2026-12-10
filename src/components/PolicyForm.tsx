"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Policy } from "@/lib/types";

interface Setting {
  key: keyof Policy;
  label: string;
  help: string;
  unit: "dollars" | "percent" | "days";
}

const SETTINGS: Setting[] = [
  { key: "tolerance_pct", label: "PO tolerance, percent", unit: "percent", help: "How far over the purchase order an invoice may go, as a share of the PO value." },
  { key: "tolerance_abs_cents", label: "PO tolerance, dollar cap", unit: "dollars", help: "The most an invoice may go over, whatever the percentage. The smaller of the two limits applies." },
  { key: "second_approval_over_cents", label: "Automatic approval limit", unit: "dollars", help: "Invoices above this total always go to the controller, even if every check passes." },
  { key: "duplicate_window_days", label: "Duplicate look-back, days", unit: "days", help: "A look-alike invoice number with the same amount within this many days is held as a likely duplicate." },
  { key: "max_invoice_age_days", label: "Oldest invoice accepted, days", unit: "days", help: "Invoices dated further back than this are held." },
  { key: "arithmetic_tolerance_cents", label: "Rounding allowance", unit: "dollars", help: "How far the lines and tax may differ from the printed total before it counts as an error." },
];

export function PolicyForm({ policy, version, role }: { policy: Policy; version: number; role: string }) {
  const router = useRouter();
  const show = (s: Setting) => String(s.unit === "dollars" ? policy[s.key] / 100 : policy[s.key]);
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(SETTINGS.map((s) => [s.key, show(s)])));
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = role === "controller";
  const changed = SETTINGS.some((s) => values[s.key] !== show(s));

  async function save() {
    setBusy(true);
    setMessage(null);
    const next = Object.fromEntries(SETTINGS.map((s) => [s.key, s.unit === "dollars" ? Math.round(Number(values[s.key]) * 100) : Number(values[s.key])]));
    const res = await fetch("/api/policy", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ actor: role, note, policy: next }) });
    const body = await res.json();
    setBusy(false);
    if (!res.ok) {
      setMessage({ ok: false, text: body.error ?? "Could not save." });
      return;
    }
    setNote("");
    setMessage({ ok: true, text: `Saved as version ${body.version}. Invoices processed from now on use it; earlier decisions keep the version they were made under.` });
    router.refresh();
  }

  return (
    <div className="rounded-lg border border-line bg-white">
      <div className="border-b border-line px-4 py-3">
        <h2 className="text-sm font-semibold">Current policy: version {version}</h2>
        {!canEdit && <p className="mt-0.5 text-xs text-muted">Only the controller can change these. Switch role at the top right to try it.</p>}
      </div>
      <div className="divide-y divide-line">
        {SETTINGS.map((s) => (
          <div key={s.key} className="grid gap-2 px-4 py-3 sm:grid-cols-[1fr_180px] sm:items-center">
            <div>
              <label htmlFor={s.key} className="text-sm font-medium">{s.label}</label>
              <p className="text-xs text-muted">{s.help}</p>
            </div>
            <div className="flex items-center gap-2">
              {s.unit === "dollars" && <span className="text-sm text-muted">$</span>}
              <input
                id={s.key}
                type="number"
                min={0}
                step={s.unit === "days" ? 1 : "any"}
                disabled={!canEdit}
                value={values[s.key]}
                onChange={(e) => setValues({ ...values, [s.key]: e.target.value })}
                className="w-full rounded-md border border-line px-3 py-1.5 text-right text-sm tabular-nums disabled:bg-wash disabled:text-muted"
              />
              {s.unit === "percent" && <span className="text-sm text-muted">%</span>}
            </div>
          </div>
        ))}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-3">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for the change (optional)" aria-label="Reason for the change" className="min-w-0 flex-1 rounded-md border border-line px-3 py-1.5 text-sm" />
          <button type="button" disabled={busy || !changed} onClick={save} className="rounded-md bg-brand px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "Saving…" : "Save as new version"}
          </button>
        </div>
      )}
      {message && <p role="status" className={`border-t border-line px-4 py-3 text-sm font-medium ${message.ok ? "text-ok" : "text-bad"}`}>{message.text}</p>}
    </div>
  );
}
