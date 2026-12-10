// Accuracy test. Reads test invoices with the real model, exactly as the live
// pipeline does (text cross-check for digital PDFs, double reading for scans),
// and scores each field and the final decision against the known answer.
// Uses no database: the rules run against the starting reference data each
// time, so runs do not affect each other.
//
// Two test sets:
//   labelled  13 invoices with a hand-written expected decision (data/seed.json)
//   stress    48 generated invoices in varied formats and scan qualities
//             (data/stress.json). Expected decision = the rules run on the
//             known-correct reading.
//
// Usage:  npm run eval -- labelled 3      (set, runs per invoice)
//         npm run eval -- stress 1
//         npm run eval -- stress 1 rescore   (no model calls: re-run the rules
//                                              on the readings saved last time)
// The model comes from CLEARWAY_MODEL. Results are merged into
// data/accuracy.json under "<set>|<model>", so several models can be compared.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { perfectExtraction, samples, seedContext, seedVendors, type SampleSpec } from "../src/lib/fixtures";
import { squash } from "../src/lib/money";
import { inspectPdf } from "../src/lib/pipeline";
import { MODEL, readChecked } from "../src/lib/reader";
import { evaluate, findVendor, lineCategory } from "../src/lib/rules";
import type { Extraction } from "../src/lib/types";

const SET = process.argv[2] === "stress" ? "stress" : "labelled";
const REPEATS = Math.max(1, Number(process.argv[3] ?? (SET === "stress" ? 1 : 3)));
const RESCORE = process.argv[4] === "rescore";
const CONCURRENCY = 4;
const root = path.join(__dirname, "..");

type Spec = SampleSpec & { scenario?: string; variation?: Record<string, string | number | null> };
const specs: Spec[] =
  SET === "stress" ? (JSON.parse(readFileSync(path.join(root, "data", "stress.json"), "utf8")).invoices as Spec[]) : (samples as Spec[]);
const dir = SET === "stress" ? path.join(root, "samples", "stress") : path.join(root, "samples");

// Every reading is saved, so a change to the rules can be re-scored for free.
const cacheDir = path.join(root, "data", "eval-readings");
mkdirSync(cacheDir, { recursive: true });
const cacheFile = (key: string, n: number) => path.join(cacheDir, `${SET}-${MODEL}-${key}-${n}.json`);

// The rules only care whether a line is the base move, a named extra, or an
// ordinary charge. "Service", "parts", "storage" and "other" are all ordinary.
const ORDINARY = new Set(["service", "parts", "storage", "other"]);
const lineKind = (c: string) => (ORDINARY.has(c) ? "ordinary" : c);

const poKey = (v: string | null) => (v === null ? null : squash(v).replace(/^PO/, ""));
const FIELDS: { name: string; get: (e: Extraction) => string | null }[] = [
  // Vendor counts as right when it resolves to the same vendor on file.
  { name: "Vendor name", get: (e) => findVendor(e.vendor_name.value, seedVendors)?.id ?? e.vendor_name.value?.toLowerCase() ?? null },
  { name: "Invoice number", get: (e) => e.invoice_number.value },
  { name: "Invoice date", get: (e) => e.invoice_date.value },
  { name: "PO number", get: (e) => poKey(e.po_number.value) },
  { name: "Total", get: (e) => (e.total_cents.value === null ? null : (e.total_cents.value / 100).toFixed(2)) },
  { name: "Currency", get: (e) => e.currency ?? "USD" },
  { name: "Bank account ending", get: (e) => e.bank_account_last4.value },
  { name: "Line amounts", get: (e) => e.lines.map((l) => ((l.amount_cents ?? 0) / 100).toFixed(2)).join(", ") },
  // Scored after the keyword safeguard, because that is what the rules use.
  { name: "Line types", get: (e) => e.lines.map((l) => lineKind(lineCategory(l))).join(", ") },
];

type Verdict = "correct" | "wrong_approval" | "unnecessary_stop" | "wrong_reason";

interface RunResult {
  outcome: string;
  owner: string | null;
  rule: string | null;
  verdict: Verdict;
  decision_correct: boolean;
  field_errors: { field: string; expected: string | null; got: string | null }[];
  ms: number;
  cost_usd: number | null;
  error?: string;
}

function expectedFor(spec: Spec): { outcome: string; owner: string | null; rule: string | null } {
  if (SET === "labelled") {
    const e = spec.expect as { outcome: string; owner?: string; rule?: string };
    return { outcome: e.outcome, owner: e.owner ?? null, rule: e.rule ?? null };
  }
  const d = evaluate(perfectExtraction(spec), seedContext()).decision;
  return { outcome: d.outcome, owner: d.owner ?? null, rule: d.rule_id ?? null };
}

function verdictOf(expected: { outcome: string; owner: string | null; rule: string | null }, got: { outcome: string; owner: string | null; rule: string | null }): Verdict {
  if (got.outcome === expected.outcome && got.owner === expected.owner && got.rule === expected.rule) return "correct";
  if (got.outcome === "approved") return "wrong_approval";
  if (expected.outcome === "approved") return "unnecessary_stop";
  return "wrong_reason";
}

async function one(spec: Spec, n: number): Promise<RunResult> {
  const expected = expectedFor(spec);
  const bytes = readFileSync(path.join(dir, spec.file));
  try {
    let read: Awaited<ReturnType<typeof readChecked>>["read"];
    if (RESCORE) {
      read = JSON.parse(readFileSync(cacheFile(spec.key, n), "utf8"));
    } else {
      const { text } = await inspectPdf(bytes);
      ({ read } = await readChecked(bytes, text));
      writeFileSync(cacheFile(spec.key, n), JSON.stringify(read));
    }
    const ex = read.extraction;
    const truth = perfectExtraction(spec);
    const field_errors: RunResult["field_errors"] = [];
    if (ex.document_type !== truth.document_type) field_errors.push({ field: "Document type", expected: truth.document_type, got: ex.document_type });
    // Header and line fields are only well defined on an invoice.
    if (truth.document_type === "invoice") {
      for (const f of FIELDS) {
        const want = f.get(truth);
        const got = f.get(ex);
        if (want !== got) field_errors.push({ field: f.name, expected: want, got });
      }
    }
    const d = evaluate(ex, seedContext()).decision;
    const got = { outcome: d.outcome, owner: d.owner ?? null, rule: d.rule_id ?? null };
    const verdict = verdictOf(expected, got);
    return { ...got, verdict, decision_correct: verdict === "correct", field_errors, ms: read.ms, cost_usd: read.cost_usd };
  } catch (e) {
    // In the app a failed reading goes to the clerk, so score it that way.
    const got = { outcome: "hold", owner: "clerk", rule: "unreadable" };
    return { ...got, verdict: verdictOf(expected, got), decision_correct: false, field_errors: [], ms: 0, cost_usd: null, error: e instanceof Error ? e.message : String(e) };
  }
}

async function main() {
  const jobs = specs.flatMap((s) => Array.from({ length: REPEATS }, (_, n) => ({ spec: s, n })));
  const results = new Map<string, RunResult[]>();
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < jobs.length) {
        const { spec, n } = jobs[next++];
        const r = await one(spec, n);
        results.set(spec.key, [...(results.get(spec.key) ?? []), r]);
        const who = r.owner ? "/" + r.owner : "";
        const why = r.rule ? " (" + r.rule + ")" : "";
        const errs = r.field_errors.length ? "  fields: " + r.field_errors.map((f) => `${f.field} [${f.expected} -> ${f.got}]`).join("; ") : "";
        console.log(`${spec.key.padEnd(20)} ${r.verdict.padEnd(16)} ${r.outcome}${who}${why}${errs}${r.error ? "  ERROR " + r.error : ""}`);
      }
    }),
  );

  const all = [...results.values()].flat();
  const fieldTotals = new Map<string, { correct: number; total: number }>();
  for (const spec of specs) {
    const isInvoice = perfectExtraction(spec).document_type === "invoice";
    for (const r of results.get(spec.key) ?? []) {
      if (r.error) continue;
      for (const name of ["Document type", ...(isInvoice ? FIELDS.map((f) => f.name) : [])]) {
        const t = fieldTotals.get(name) ?? { correct: 0, total: 0 };
        t.total++;
        if (!r.field_errors.some((f) => f.field === name)) t.correct++;
        fieldTotals.set(name, t);
      }
    }
  }
  const costs = all.map((r) => r.cost_usd).filter((c): c is number => c !== null);
  const times = all.filter((r) => !r.error).map((r) => r.ms).sort((a, b) => a - b);
  const count = (v: Verdict) => all.filter((r) => r.verdict === v).length;
  const kindOf = (s: Spec) => (s.variation?.scan as string | null | undefined) ?? (s.scan ? "scan" : "digital");
  const byKind = new Map<string, { runs: number; correct: number; wrong_approvals: number }>();
  for (const s of specs) {
    const k = byKind.get(kindOf(s)) ?? { runs: 0, correct: 0, wrong_approvals: 0 };
    for (const r of results.get(s.key) ?? []) {
      k.runs++;
      if (r.decision_correct) k.correct++;
      if (r.verdict === "wrong_approval") k.wrong_approvals++;
    }
    byKind.set(kindOf(s), k);
  }
  const out = {
    set: SET,
    generated_at: new Date().toISOString(),
    model: MODEL,
    effort: process.env.CLEARWAY_EFFORT ?? "low",
    repeats: REPEATS,
    totals: {
      invoices: specs.length,
      runs: all.length,
      decisions_correct: count("correct"),
      // The costly mistake: paying something that should have been stopped.
      wrong_approvals: count("wrong_approval"),
      // The cheap mistake: a person looks at something that was fine.
      unnecessary_stops: count("unnecessary_stop"),
      wrong_reasons: count("wrong_reason"),
      invoices_consistent: [...results.values()].filter((runs) => new Set(runs.map((r) => `${r.outcome}/${r.owner}/${r.rule}`)).size === 1).length,
      fields_correct: [...fieldTotals.values()].reduce((n, t) => n + t.correct, 0),
      fields_total: [...fieldTotals.values()].reduce((n, t) => n + t.total, 0),
      errors: all.filter((r) => r.error).length,
      cost_usd: costs.reduce((a, b) => a + b, 0),
      cost_per_invoice_usd: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null,
      median_ms: times.length ? times[Math.floor(times.length / 2)] : null,
      slowest_ms: times.length ? times[times.length - 1] : null,
    },
    by_kind: [...byKind].map(([kind, v]) => ({ kind, ...v })),
    fields: [...fieldTotals].map(([name, t]) => ({ name, ...t })),
    samples: [...specs]
      .sort((a, b) => a.order - b.order)
      .map((s) => ({ key: s.key, title: s.title, file: s.file, kind: kindOf(s), variation: s.variation ?? null, expected: expectedFor(s), runs: results.get(s.key) ?? [] })),
  };
  const file = path.join(root, "data", "accuracy.json");
  const store: { results: Record<string, typeof out> } = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { results: {} };
  if (!store.results) store.results = {};
  store.results[`${SET}|${MODEL}`] = out;
  writeFileSync(file, JSON.stringify(store, null, 1) + "\n");
  const t = out.totals;
  console.log(
    `\n${SET} | ${MODEL}: decisions ${t.decisions_correct}/${t.runs}, wrong approvals ${t.wrong_approvals}, unnecessary stops ${t.unnecessary_stops}, wrong reason ${t.wrong_reasons}, fields ${t.fields_correct}/${t.fields_total}, errors ${t.errors}, cost $${t.cost_usd.toFixed(2)}`,
  );
}

void main();
