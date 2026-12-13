"use client";

import { standardName } from "@/lib/fieldnames";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { clock, OWNER_LABEL } from "@/lib/format";
import { fmt, fmtIn } from "@/lib/money";
import type { RunEvent, RunView as RunViewData } from "@/lib/queries";
import type { Amounts, Decision, Extraction, Field, RuleResult, Stage } from "@/lib/types";
import { StatusBadge } from "./StatusBadge";
import { PdfPane, type SourceMark } from "./PdfPane";

const STAGES: { id: Stage; label: string }[] = [
  { id: "received", label: "Received" },
  { id: "reading", label: "Reading the invoice" },
  { id: "checking", label: "Checking the document" },
  { id: "matching", label: "Finding the purchase order" },
  { id: "comparing", label: "Comparing against PO and contract" },
  { id: "deciding", label: "Decision" },
];

const WHO: Record<Stage, string> = {
  received: "Code",
  reading: "AI reads",
  checking: "Rules",
  matching: "Rules",
  comparing: "Rules",
  deciding: "Rules",
};

type StageState = "pending" | "running" | "done" | "failed";

/**
 * Everything else the reader found on the document. Each label is turned into
 * a standard name where one is known; the rest are kept and marked.
 */
function OtherDetails({ extraction }: { extraction: Extraction }) {
  const found = [
    ...extraction.references,
    ...(extraction.currency ? [{ label: "Currency", value: extraction.currency, source_text: null }] : []),
    ...(extraction.payment_terms ? [{ label: "Payment terms", value: extraction.payment_terms, source_text: null }] : []),
    ...(extraction.due_date ? [{ label: "Due date", value: extraction.due_date, source_text: null }] : []),
    ...(extraction.other_fields ?? []),
  ].map((x) => ({ ...x, known: standardName(x.label) }));
  if (found.length === 0) return null;
  const unknown = found.filter((x) => !x.known).length;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-medium text-brand">
        Other details on the document ({found.length}){unknown > 0 ? `, ${unknown} not on the standard list` : ""}
      </summary>
      <table className="mt-2 w-full">
        <thead>
          <tr className="border-b border-line text-left text-muted">
            <th className="py-1 pr-3 font-medium">Detail</th>
            <th className="py-1 pr-3 font-medium">Value</th>
            <th className="py-1 font-medium">Read from</th>
          </tr>
        </thead>
        <tbody>
          {found.map((x, i) => (
            <tr key={i} className="border-b border-line align-top last:border-0">
              <td className="py-1 pr-3">
                {x.known ? x.known.name : x.label}
                {x.known && x.known.name.toLowerCase() !== x.label.toLowerCase() && <span className="text-muted"> (printed as &quot;{x.label}&quot;)</span>}
                {!x.known && <span className="ml-1.5 rounded bg-warn-wash px-1 py-0.5 text-[10px] font-medium text-warn">not recognised</span>}
              </td>
              <td className="py-1 pr-3 text-ink">{x.value}</td>
              <td className="py-1 font-mono text-[11px] text-muted">{x.source_text ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

const DOING: Record<Stage, string> = {
  received: "Checking the file.",
  reading: "The AI is reading the document. This is the only step that takes more than a moment.",
  checking: "Running the document checks.",
  matching: "Looking for the purchase order.",
  comparing: "Comparing with the purchase order, contract and earlier invoices.",
  deciding: "Making the decision.",
};

/** A running clock, so a wait of a few seconds reads as progress and not as a stall. */
function Elapsed({ since }: { since: string | Date | null | undefined }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, []);
  const start = since ? new Date(since).getTime() : NaN;
  if (now === null || Number.isNaN(start)) return null;
  return <span className="ml-auto text-sm font-normal tabular-nums text-muted">{(Math.max(0, now - start) / 1000).toFixed(1)} s</span>;
}

function Icon({ state }: { state: StageState | "warn" | "skip" | "pass" | "fail" }) {
  const base = "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold";
  if (state === "running") return <span className={`${base} spinner border-2 border-brand border-t-transparent`} role="img" aria-label="In progress" />;
  if (state === "done" || state === "pass") return <span className={`${base} bg-ok text-white`} role="img" aria-label="Passed">✓</span>;
  if (state === "failed" || state === "fail") return <span className={`${base} bg-bad text-white`} role="img" aria-label="Problem found">!</span>;
  if (state === "warn") return <span className={`${base} bg-warn text-white`} role="img" aria-label="Passed with a note">i</span>;
  if (state === "skip") return <span className={`${base} border border-line text-muted`} role="img" aria-label="Skipped">–</span>;
  return <span className={`${base} border border-line bg-white`} role="img" aria-label="Not started" />;
}

const CONF: Record<string, string> = { high: "bg-ok-wash text-ok", medium: "bg-warn-wash text-warn", low: "bg-bad-wash text-bad" };

function FieldRow({ label, field, show, highlighted, onToggle, open }: {
  label: string;
  field: Field<string> | Field<number>;
  show: string;
  highlighted: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const missing = field.value === null;
  return (
    <>
      <tr className={`border-b border-line last:border-0 ${highlighted ? "bg-info-wash" : ""}`}>
        <th scope="row" className="w-40 px-3 py-2 text-left font-normal text-muted">{label}</th>
        <td className={`px-3 py-2 font-medium ${missing ? "text-bad" : ""}`}>{missing ? "Not found on the document" : show}</td>
        <td className="px-3 py-2">
          {!missing &&
            (field.corrected ? (
              <span className="rounded-full bg-info-wash px-2 py-0.5 text-xs font-medium text-brand">entered by a person</span>
            ) : (
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${CONF[field.confidence]}`}>{field.confidence} confidence</span>
            ))}
        </td>
        <td className="px-3 py-2 text-right">
          {!missing && (
            <button type="button" onClick={onToggle} aria-expanded={open} className="text-xs font-medium text-brand hover:underline">
              {open ? "Hide source" : "Show source"}
            </button>
          )}
        </td>
      </tr>
      {open && !missing && (
        <tr className="border-b border-line bg-wash">
          <td colSpan={4} className="px-3 py-2 text-xs text-muted">
            {field.corrected ? (
              <>{field.source_text}, replacing what the AI read.</>
            ) : (
              <>
                Read from the text <q className="font-mono text-ink">{field.source_text ?? show}</q>
                {field.page ? ` on page ${field.page}` : ""}.
              </>
            )}
            {field.verified === true && " Found again in the PDF's own text by a separate check."}
            {field.verified === false && " A separate check could not find this in the PDF's own text, so it was marked low confidence."}
            {field.agreed === true && " The scan was read twice and both readings gave this value."}
            {field.agreed === false && " The scan was read twice and the two readings gave different values, so it was marked low confidence."}
          </td>
        </tr>
      )}
    </>
  );
}

function PoBar({ data }: { data: { po_id: string; po_amount: number; billed: number; this_invoice: number; over: number; allowed: number } }) {
  const remaining = Math.max(0, data.po_amount - data.billed);
  const within = Math.min(data.this_invoice, remaining);
  const scale = Math.max(data.po_amount, data.billed + data.this_invoice);
  const w = (n: number) => `${(n / scale) * 100}%`;
  const limit = (data.po_amount / scale) * 100;
  return (
    <figure className="mt-3">
      <div className="relative">
        <div className="flex h-5 overflow-hidden rounded bg-wash" role="img" aria-label={`${fmt(data.billed)} already billed, ${fmt(within)} of this invoice fits, ${fmt(data.over)} is over the purchase order`}>
          <div className="bg-slate-400" style={{ width: w(data.billed) }} />
          <div className="bg-ok" style={{ width: w(within) }} />
          <div className="bg-bad" style={{ width: w(data.over) }} />
        </div>
        <div className="absolute -top-1 h-7 border-l-2 border-ink" style={{ left: `${limit}%` }} aria-hidden="true" />
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-slate-400" />Already billed {fmt(data.billed)}</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-ok" />This invoice, fits {fmt(within)}</span>
        {data.over > 0 && <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-bad" />Over the PO {fmt(data.over)}</span>}
        <span><span className="mr-1 inline-block h-3 border-l-2 border-ink align-middle" />{data.po_id} value {fmt(data.po_amount)}</span>
      </figcaption>
    </figure>
  );
}

function Rule({ rule, onShowFields }: { rule: RuleResult; onShowFields: (fields: string[]) => void }) {
  const po = rule.id === "po_amount" && rule.data ? (rule.data as Parameters<typeof PoBar>[0]["data"]) : null;
  return (
    <li className="rise flex gap-3 py-2.5">
      <Icon state={rule.outcome} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {rule.title}
          {rule.outcome === "fail" && (
            <span className={`ml-2 rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${rule.severity === "reject" ? "bg-bad-wash text-bad" : "bg-warn-wash text-warn"}`}>
              {rule.severity === "reject" ? "Reject" : `Hold · ${OWNER_LABEL[rule.owner ?? "clerk"]}`}
            </span>
          )}
        </p>
        <p className={`mt-0.5 text-sm ${rule.outcome === "skip" ? "text-muted" : "text-ink"}`}>{rule.message}</p>
        {po && <PoBar data={po} />}
        {rule.fields && rule.fields.length > 0 && rule.outcome !== "skip" && (
          <button type="button" onClick={() => onShowFields(rule.fields!)} className="mt-1 text-xs font-medium text-brand hover:underline">
            Show what this check read
          </button>
        )}
      </div>
    </li>
  );
}

function CorrectionForm({ invoiceId, extraction, owner, role, onDone }: {
  invoiceId: string;
  extraction: Extraction;
  owner: string | null;
  role: string;
  onDone: () => void;
}) {
  const start = {
    vendor_name: extraction.vendor_name.value ?? "",
    invoice_number: extraction.invoice_number.value ?? "",
    invoice_date: extraction.invoice_date.value ?? "",
    po_number: extraction.po_number.value ?? "",
    total: extraction.total_cents.value === null ? "" : (extraction.total_cents.value / 100).toFixed(2),
  };
  const [values, setValues] = useState(start);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels: [keyof typeof start, string, string][] = [
    ["vendor_name", "Vendor", ""],
    ["invoice_number", "Invoice number", ""],
    ["invoice_date", "Invoice date", "YYYY-MM-DD"],
    ["po_number", "PO number", ""],
    ["total", "Total ($)", "1250.00"],
  ];
  const changed = Object.fromEntries(labels.filter(([k]) => values[k].trim() !== start[k]).map(([k]) => [k, values[k]]));
  const doubtful = (k: keyof typeof start) => {
    const f = k === "total" ? extraction.total_cents : extraction[k];
    return f.value === null || f.confidence === "low";
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/corrections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actor: role, fields: changed, note }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not save.");
      setNote("");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-lg border border-line bg-white" open={labels.some(([k]) => doubtful(k))}>
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Correct what was read, then re-check</summary>
      <div className="border-t border-line px-4 py-3">
        <p className="text-xs text-muted">
          Type in a value the reading missed or got wrong, looking at the document on the left. You supply the facts; the same checks run again and make the decision. This belongs to the{" "}
          {OWNER_LABEL[owner ?? "clerk"].replace("Buyer", "buyer")} or the controller.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {labels.map(([k, label, hint]) => (
            <label key={k} className="block text-xs font-medium text-muted">
              {label}
              {doubtful(k) && <span className="ml-1 text-bad">needs checking</span>}
              <input
                value={values[k]}
                placeholder={hint}
                onChange={(e) => setValues({ ...values, [k]: e.target.value })}
                className={`mt-1 w-full rounded-md border px-3 py-1.5 text-sm text-ink ${doubtful(k) ? "border-bad" : "border-line"}`}
              />
            </label>
          ))}
          <label className="block text-xs font-medium text-muted sm:col-span-2">
            Where the value came from
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: read from the original paper copy." className="mt-1 w-full rounded-md border border-line px-3 py-1.5 text-sm text-ink" />
          </label>
        </div>
        {error && <p role="alert" className="mt-2 text-sm font-medium text-bad">{error}</p>}
        <button type="button" disabled={busy || Object.keys(changed).length === 0} onClick={save} className="mt-3 rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Re-checking…" : "Save and re-check"}
        </button>
      </div>
    </details>
  );
}

function Actions({ invoiceId, status, owner, role, draft, onDone }: {
  invoiceId: string;
  status: string;
  owner: string | null;
  role: string;
  draft: Decision["draft_message"];
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const isOverride = status !== "hold";

  async function act(action: "approve" | "reject" | "request_info", text = note) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invoices/${invoiceId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actor: role, action, note: text }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "That did not work.");
      setNote("");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {draft && (
        <details className="rounded-lg border border-line bg-white">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Drafted message to {draft.to}</summary>
          <div className="border-t border-line px-4 py-3">
            <p className="text-sm font-medium">{draft.subject}</p>
            <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-muted">{draft.body}</pre>
            <div className="mt-3 flex items-center gap-3">
              <button
                type="button"
                className="rounded-md border border-line px-3 py-1.5 text-sm font-medium hover:bg-wash"
                onClick={async () => {
                  await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`);
                  setCopied(true);
                  void act("request_info", `Copied the drafted message to ${draft.to}: "${draft.subject}"`);
                }}
              >
                Copy message and log it
              </button>
              {copied && <span className="text-xs text-ok">Copied. Nothing is sent automatically.</span>}
            </div>
          </div>
        </details>
      )}
      <div className="rounded-lg border border-line bg-white p-4">
        <p className="text-sm font-medium">{isOverride ? "Override this decision" : "Resolve this hold"}</p>
        <p className="mt-0.5 text-xs text-muted">
          {isOverride
            ? "Only the controller can overturn a finished decision."
            : `This hold belongs to the ${OWNER_LABEL[owner ?? "clerk"].replace("Buyer", "buyer")}. The controller can also step in.`}{" "}
          You are viewing as <strong>{OWNER_LABEL[role]}</strong>. A note is required and goes on the record.
        </p>
        <label className="mt-3 block text-xs font-medium text-muted" htmlFor="note">Why</label>
        <textarea
          id="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="For example: buyer confirmed the extra load was ordered by phone."
          className="mt-1 w-full rounded-md border border-line px-3 py-2 text-sm"
        />
        {error && <p role="alert" className="mt-2 text-sm font-medium text-bad">{error}</p>}
        <div className="mt-3 flex gap-2">
          {status !== "approved" && (
            <button type="button" disabled={busy} onClick={() => act("approve")} className="rounded-md bg-ok px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">
              Approve for payment
            </button>
          )}
          {status !== "rejected" && (
            <button type="button" disabled={busy} onClick={() => act("reject")} className="rounded-md bg-bad px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">
              Reject
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function RunView({ initial, role }: { initial: RunViewData; role: string }) {
  const runId = initial.run.id;
  const finishedAtLoad = initial.run.status === "done" || initial.run.status === "failed";
  const [view, setView] = useState(initial);
  // Events already saved when the page loads are shown at once. New ones are
  // revealed one at a time so a person can follow them: the rule stages finish
  // within milliseconds of each other.
  const [events, setEvents] = useState<RunEvent[]>(initial.events);
  const queue = useRef<RunEvent[]>([]);
  const seen = useRef(new Set(initial.events.map((e) => e.seq)));
  const ended = useRef(finishedAtLoad);
  const [revealedAll, setRevealedAll] = useState(finishedAtLoad);
  const [openField, setOpenField] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const fieldsRef = useRef<HTMLDivElement>(null);

  const refresh = async () => {
    const res = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
    if (res.ok) {
      const next: RunViewData = await res.json();
      setView(next);
      setEvents(next.events);
    }
  };

  useEffect(() => {
    if (finishedAtLoad) return;
    let closed = false;
    let poll: ReturnType<typeof setInterval> | null = null;
    const push = (e: RunEvent) => {
      if (seen.current.has(e.seq)) return;
      seen.current.add(e.seq);
      queue.current.push(e);
    };
    const last = initial.events.at(-1)?.seq ?? 0;
    const source = new EventSource(`/api/runs/${runId}/events?after=${last}`);
    source.addEventListener("stage", (m) => push(JSON.parse((m as MessageEvent).data)));
    source.addEventListener("end", () => {
      source.close();
      ended.current = true;
    });
    source.onerror = () => {
      // If the live stream cannot be kept open, fall back to asking every second.
      if (closed || poll || source.readyState !== EventSource.CLOSED) return;
      poll = setInterval(async () => {
        const res = await fetch(`/api/runs/${runId}`, { cache: "no-store" });
        if (!res.ok) return;
        const v: RunViewData = await res.json();
        v.events.forEach(push);
        if (v.run.status === "done" || v.run.status === "failed") {
          if (poll) clearInterval(poll);
          ended.current = true;
        }
      }, 1000);
    };
    // An event is shown as soon as it arrives. The rule stages finish within
    // milliseconds of each other, so a backlog is spaced out just enough for
    // the eye to follow; a stage's "started" and "finished" go on together
    // when both are already waiting.
    const reveal = setInterval(() => {
      const next = queue.current.shift();
      if (next) {
        const batch = [next];
        if (next.status === "started" && queue.current[0]?.stage === next.stage) batch.push(queue.current.shift()!);
        setEvents((prev) => [...prev, ...batch]);
      } else if (ended.current) {
        // Everything has been shown: load the saved result and stop.
        clearInterval(reveal);
        setRevealedAll(true);
        void refresh();
      }
    }, 140);
    return () => {
      closed = true;
      source.close();
      clearInterval(reveal);
      if (poll) clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const byStage = useMemo(() => {
    const map = new Map<string, RunEvent>();
    for (const e of events) map.set(e.stage, e);
    return map;
  }, [events]);
  const state = (s: Stage): StageState => {
    const e = byStage.get(s);
    if (!e) return "pending";
    return e.status === "started" ? "running" : e.status === "done" ? "done" : "failed";
  };
  const detail = <T,>(s: Stage, key: string): T | null => {
    const e = byStage.get(s);
    return e && e.status !== "started" && e.detail ? ((e.detail[key] as T) ?? null) : null;
  };

  const extraction = detail<Extraction>("reading", "extraction") ?? (finishedAtLoad ? view.run.extraction : null);
  const rulesFor = (s: Stage): RuleResult[] =>
    detail<RuleResult[]>(s, "rules") ?? (finishedAtLoad ? (view.run.evaluation?.rules.filter((r) => r.stage === s) ?? []) : []);
  const decision = detail<Decision>("deciding", "decision") ?? (finishedAtLoad ? (view.run.evaluation?.decision ?? null) : null);
  const amounts = detail<Amounts>("deciding", "amounts") ?? view.run.evaluation?.amounts ?? null;
  const runFailed = [...byStage.values()].find((e) => e.status === "failed" && !["checking", "matching", "comparing"].includes(e.stage));
  const finished = revealedAll || finishedAtLoad;
  const inv = view.invoice;
  const status = finished ? inv.status : "processing";

  const current = STAGES.find((s) => state(s.id) === "running") ?? STAGES.find((s) => state(s.id) === "pending") ?? null;

  const showFields = (fields: string[]) => {
    setHighlight(fields);
    setOpenField(fields[0] ?? null);
    fieldsRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  // Amounts read off the page are shown in the currency they were billed in.
  const billedIn = amounts?.original?.currency ?? extraction?.currency ?? "USD";
  const tone = decision?.outcome === "approved" ? "border-ok bg-ok-wash" : decision?.outcome === "rejected" ? "border-bad bg-bad-wash" : "border-warn bg-warn-wash";
  const fieldRows: [string, string, Field<string> | Field<number>, string][] = extraction
    ? [
        ["vendor_name", "Vendor", extraction.vendor_name, extraction.vendor_name.value ?? ""],
        ["invoice_number", "Invoice number", extraction.invoice_number, extraction.invoice_number.value ?? ""],
        ["invoice_date", "Invoice date", extraction.invoice_date, extraction.invoice_date.value ?? ""],
        ["po_number", "PO number", extraction.po_number, extraction.po_number.value ?? ""],
        ["subtotal_cents", "Subtotal", extraction.subtotal_cents, fmtIn(extraction.subtotal_cents.value, billedIn)],
        ["tax_cents", "Tax", extraction.tax_cents, fmtIn(extraction.tax_cents.value, billedIn)],
        ["total_cents", "Total", extraction.total_cents, fmtIn(extraction.total_cents.value, billedIn)],
        ["bank_account_last4", "Pay to account ending", extraction.bank_account_last4, extraction.bank_account_last4.value ?? ""],
      ]
    : [];
  // The value whose source is open is also marked on the document itself.
  const openRow = fieldRows.find((r) => r[0] === openField);
  const mark: SourceMark =
    openRow && openRow[2].value !== null && !openRow[2].corrected
      ? { text: openRow[2].source_text ?? openRow[3], page: openRow[2].page ?? null }
      : null;
  const optional = new Set(["po_number", "subtotal_cents", "tax_cents", "bank_account_last4"]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="lg:sticky lg:top-4 lg:self-start">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">{inv.file_name ?? "Document"}</h2>
          <a href={`/api/runs/${runId}/file`} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand hover:underline">Open in new tab</a>
        </div>
        <PdfPane url={`/api/runs/${runId}/file`} mark={mark} />
      </div>

      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight">
            {inv.vendor_name ?? extraction?.vendor_name.value ?? "New invoice"}
            {(inv.invoice_number ?? extraction?.invoice_number.value) && <span className="ml-2 font-mono text-base font-normal text-muted">{inv.invoice_number ?? extraction?.invoice_number.value}</span>}
          </h1>
          <StatusBadge status={status} owner={inv.resolution ? null : inv.owner} />
        </div>

        {finished && decision && (
          <section className={`rise rounded-lg border-l-4 p-4 ${tone}`} aria-live="polite">
            <p className="text-lg font-semibold">{decision.headline}</p>
            <p className="mt-1 text-sm">{decision.reason}</p>
            {decision.also.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                {decision.also.map((a, i) => <li key={i}>{decision.outcome === "approved" ? "Note: " : "Also: "}{a}</li>)}
              </ul>
            )}
            <p className="mt-3 text-sm"><span className="font-semibold">What happens next: </span>{decision.next_step}</p>
            {inv.resolution && <p className="mt-3 rounded bg-white/70 px-3 py-2 text-sm font-medium">{inv.resolution}</p>}
          </section>
        )}
        {!finished && (
          <section className="rounded-lg border-l-4 border-line bg-white p-4" aria-live="polite">
            <p className="flex items-center gap-2 text-lg font-semibold">
              <span className="spinner inline-block h-4 w-4 rounded-full border-2 border-brand border-t-transparent" aria-hidden="true" />
              {current ? current.label : "Starting"}
              <Elapsed since={view.invoice.created_at} />
            </p>
            <p className="mt-1 text-sm text-muted">{current ? DOING[current.id] : "Getting the document ready."}</p>
            <p className="mt-3 text-sm text-muted">The decision will appear here.</p>
          </section>
        )}
        {finished && !decision && (runFailed || view.run.status === "failed") && (
          <section className="rise rounded-lg border-l-4 border-warn bg-warn-wash p-4" aria-live="polite">
            <p className="text-lg font-semibold">Sent to the AP clerk</p>
            <p className="mt-1 text-sm">{runFailed?.summary ?? inv.reason ?? "Processing did not finish."}</p>
            <p className="mt-3 text-sm"><span className="font-semibold">What happens next: </span>A person reads this invoice and decides it by hand. Nothing was approved or paid.</p>
            {inv.resolution && <p className="mt-3 rounded bg-white/70 px-3 py-2 text-sm font-medium">{inv.resolution}</p>}
          </section>
        )}

        <section className="rounded-lg border border-line bg-white">
          <h2 className="border-b border-line px-4 py-3 text-sm font-semibold">What happened, step by step</h2>
          <ol>
            {STAGES.map((s) => {
              const st = state(s.id);
              const e = byStage.get(s.id);
              const rules = rulesFor(s.id);
              return (
                <li key={s.id} className="border-b border-line px-4 py-3 last:border-0">
                  <div className="flex gap-3">
                    <Icon state={st} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <p className={`text-sm font-semibold ${st === "pending" ? "text-muted" : ""}`}>{s.label}</p>
                        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${s.id === "reading" ? "bg-info-wash text-brand" : "bg-wash text-muted"}`}>{WHO[s.id]}</span>
                      </div>
                      {e && <p className="mt-0.5 text-sm text-muted">{e.summary}</p>}

                      {s.id === "reading" && st === "running" && (
                        <div className="mt-3 space-y-2" aria-hidden="true">
                          {[72, 48, 56, 40, 64].map((w, i) => (
                            <div key={i} className="flex gap-3">
                              <div className="skeleton h-4 w-28 rounded" />
                              <div className="skeleton h-4 rounded" style={{ width: `${w}%` }} />
                            </div>
                          ))}
                        </div>
                      )}

                      {s.id === "reading" && extraction && (
                        <div ref={fieldsRef} className="rise mt-3 space-y-3">
                          <div className="overflow-x-auto rounded-md border border-line">
                            <table className="w-full text-sm">
                              <caption className="sr-only">Details read from the invoice</caption>
                              <tbody>
                                {fieldRows
                                  .filter(([key, , f]) => !(optional.has(key) && f.value === null && key !== "po_number"))
                                  .map(([key, label, f, show]) => (
                                    <FieldRow key={key} label={label} field={f} show={show} highlighted={highlight.includes(key)} open={openField === key} onToggle={() => setOpenField(openField === key ? null : key)} />
                                  ))}
                              </tbody>
                            </table>
                          </div>
                          {extraction.lines.length > 0 && (
                            <div className="overflow-x-auto rounded-md border border-line">
                              <table className="w-full text-sm">
                                <caption className="sr-only">Line items read from the invoice</caption>
                                <thead>
                                  <tr className="border-b border-line text-left text-xs text-muted">
                                    <th className="px-3 py-1.5 font-medium">Line</th>
                                    <th className="px-3 py-1.5 font-medium">Type</th>
                                    <th className="px-3 py-1.5 text-right font-medium">Amount</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {extraction.lines.map((l, i) => (
                                    <tr key={i} className="border-b border-line last:border-0">
                                      <td className="px-3 py-1.5">{l.description}</td>
                                      <td className="px-3 py-1.5 text-muted">{l.category.replace(/_/g, " ")}</td>
                                      <td className="px-3 py-1.5 text-right tabular-nums">{fmtIn(l.amount_cents, billedIn)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                          <OtherDetails extraction={extraction} />
                        </div>
                      )}

                      {rules.length > 0 &&
                        (finishedAtLoad && rules.every((r) => r.outcome === "pass" || r.outcome === "skip") ? (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-xs font-medium text-brand">Show the {rules.length === 1 ? "check" : `${rules.length} checks`}</summary>
                            <ul className="mt-2 divide-y divide-line border-t border-line">
                              {rules.map((r) => <Rule key={r.id} rule={r} onShowFields={showFields} />)}
                            </ul>
                          </details>
                        ) : (
                          <ul className="mt-2 divide-y divide-line border-t border-line">
                            {rules.map((r) => <Rule key={r.id} rule={r} onShowFields={showFields} />)}
                          </ul>
                        ))}

                      {s.id === "deciding" && finished && decision && amounts && decision.suggested_payment_cents !== null && decision.outcome === "hold" && (
                        <p className="mt-2 rounded-md bg-wash px-3 py-2 text-sm">
                          Payable now under the contract: <strong>{fmt(decision.suggested_payment_cents)}</strong> of {fmt(amounts.total_cents)}. In dispute: <strong>{fmt(amounts.accessorial_disputed_cents)}</strong>.
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {finished && (
          <>
            {inv.status === "hold" && !inv.resolution && extraction && (
              <CorrectionForm key={events.length} invoiceId={inv.id} extraction={extraction} owner={inv.owner} role={role} onDone={refresh} />
            )}
            <Actions invoiceId={inv.id} status={inv.status} owner={inv.owner} role={role} draft={decision?.draft_message ?? null} onDone={refresh} />

            <section className="rounded-lg border border-line bg-white">
              <h2 className="border-b border-line px-4 py-3 text-sm font-semibold">Audit trail</h2>
              <ul className="divide-y divide-line">
                {view.audit.map((a, i) => (
                  <li key={i} className="px-4 py-2.5 text-sm">
                    <span className="font-medium">{OWNER_LABEL[a.actor] ?? a.actor}</span> · {a.action} <span className="text-muted">· {clock(a.at)}</span>
                    {a.note && <p className="mt-0.5 text-muted">{a.note}</p>}
                  </li>
                ))}
                {view.audit.length === 0 && <li className="px-4 py-2.5 text-sm text-muted">No decision was recorded for this run.</li>}
              </ul>
            </section>

            <p className="text-xs text-muted">
              {view.run.model && <>Read by {view.run.model}. </>}
              {view.run.input_tokens !== null && <>{view.run.input_tokens?.toLocaleString()} tokens in, {view.run.output_tokens?.toLocaleString()} out. </>}
              {view.run.cost_usd !== null && <>Model cost ${view.run.cost_usd?.toFixed(3)}. </>}
              {inv.processing_ms !== null && <>Total time {(inv.processing_ms / 1000).toFixed(1)} s. </>}
              {view.run.policy_version !== null && <>Decided under <Link href="/policy" className="text-brand hover:underline">policy version {view.run.policy_version}</Link>.</>}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
