// The pipeline: six stages, each saved as events as it happens. The screen
// only watches these events; the work does not depend on a browser being open.

import { createHash } from "node:crypto";
import { getDb, newId, type Db } from "./db";
import { perfectExtraction, samples, seedFx } from "./fixtures";
import { fmt, normaliseInvoiceNumber, plural } from "./money";
import { MODEL, readChecked, ReaderError, verifyAgainstText } from "./reader";
import { evaluate } from "./rules";
import type { Evaluation, Extraction, Field, Policy, PriorInvoice, PurchaseOrder, RateCard, RuleContext, Stage, Vendor } from "./types";

export const STAGES: { id: Stage; label: string; doing: string }[] = [
  { id: "received", label: "Received", doing: "Checking the file" },
  { id: "reading", label: "Reading the invoice", doing: "Reading every field from the document" },
  { id: "checking", label: "Checking the document", doing: "Checking details, arithmetic, vendor and bank account" },
  { id: "matching", label: "Finding the purchase order", doing: "Looking for the purchase order" },
  { id: "comparing", label: "Comparing against PO and contract", doing: "Comparing with past invoices, the contract and the PO" },
  { id: "deciding", label: "Decision", doing: "Deciding" },
];

// The host refuses request bodies over 4.5 MB, so the limit sits under that.
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_PAGES = 10;

export async function currentPolicy(db: Db): Promise<{ version: number; policy: Policy }> {
  const rows = await db.query<{ version: number; policy: Policy }>("SELECT version, policy FROM policy_versions ORDER BY version DESC LIMIT 1");
  return rows[0];
}

export async function loadContext(db: Db, policy: Policy): Promise<RuleContext> {
  const [vendors, pos, rateCards, history] = await Promise.all([
    db.query<Vendor>("SELECT id, name, category, status, bank_last4, currency FROM vendors"),
    db.query<PurchaseOrder>("SELECT id, vendor_id, description, ref, amount_cents, billed_cents FROM purchase_orders"),
    db.query<RateCard>("SELECT * FROM rate_cards"),
    db.query<PriorInvoice>(
      `SELECT id, latest_run_id AS run_id, vendor_id, invoice_number, invoice_date, total_cents, po_id, status
       FROM invoices WHERE status IN ('approved','hold','rejected') AND invoice_number IS NOT NULL`,
    ),
  ]);
  return { vendors, pos, rateCards, history, policy, fx: seedFx, today: new Date().toISOString().slice(0, 10) };
}

/** Store the file and create the invoice and run records. Returns at once. */
export async function createRun(input: { bytes: Buffer; name: string; source: "upload" | "sample"; sampleKey?: string }): Promise<{ runId: string; invoiceId: string }> {
  const db = await getDb();
  const fileId = newId("file");
  const invoiceId = newId("inv");
  const runId = newId("run");
  const sha = createHash("sha256").update(input.bytes).digest("hex");
  await db.tx(async (t) => {
    await t.query("INSERT INTO files (id, name, sha256, size, bytes) VALUES ($1,$2,$3,$4,$5)", [fileId, input.name, sha, input.bytes.length, input.bytes]);
    await t.query(
      "INSERT INTO invoices (id, source, sample_key, file_id, file_name, latest_run_id, status) VALUES ($1,$2,$3,$4,$5,$6,'processing')",
      [invoiceId, input.source, input.sampleKey ?? null, fileId, input.name, runId],
    );
    await t.query("INSERT INTO runs (id, invoice_id, status) VALUES ($1,$2,'queued')", [runId, invoiceId]);
  });
  return { runId, invoiceId };
}

export async function inspectPdf(bytes: Buffer): Promise<{ pages: number; text: string }> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(doc, { mergePages: true });
  return { pages: totalPages, text: typeof text === "string" ? text : (text as string[]).join("\n") };
}

type Emit = (stage: Stage, status: "started" | "done" | "failed", summary: string, detail?: unknown) => Promise<void>;
const doing = (s: Stage) => STAGES.find((x) => x.id === s)!.doing;

function makeEmit(db: Db, runId: string, startSeq = 0): Emit {
  let seq = startSeq;
  return async (stage, status, summary, detail) => {
    seq += 1;
    await db.query("INSERT INTO run_events (run_id, seq, stage, status, summary, detail) VALUES ($1,$2,$3,$4,$5,$6::jsonb)", [
      runId, seq, stage, status, summary, detail === undefined ? null : JSON.stringify(detail),
    ]);
  };
}

export async function executeRun(runId: string): Promise<void> {
  const db = await getDb();
  const emit = makeEmit(db, runId);

  const claimed = await db.query<{ invoice_id: string }>(
    "UPDATE runs SET status = 'running', started_at = now() WHERE id = $1 AND status = 'queued' RETURNING invoice_id",
    [runId],
  );
  if (claimed.length === 0) return; // already picked up: running a stage twice must be harmless
  const invoiceId = claimed[0].invoice_id;
  const started = Date.now();

  const failToPerson = async (stage: Stage, summary: string, error: string) => {
    await emit(stage, "failed", summary);
    await db.query("UPDATE runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1", [runId, error]);
    await db.query(
      "UPDATE invoices SET status = 'hold', owner = 'clerk', rule_id = 'unreadable', reason = $2, processing_ms = $3, decided_at = now() WHERE id = $1",
      [invoiceId, summary, Date.now() - started],
    );
  };

  try {
    // ---- 1. Received ----
    await emit("received", "started", doing("received"));
    const [file] = await db.query<{ name: string; sha256: string; size: number; bytes: Uint8Array }>(
      "SELECT f.name, f.sha256, f.size, f.bytes FROM files f JOIN invoices i ON i.file_id = f.id WHERE i.id = $1",
      [invoiceId],
    );
    const bytes = Buffer.from(file.bytes);
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
      await failToPerson("received", "This file is not a PDF, so it cannot be processed.", "not a pdf");
      return;
    }
    let pages = 1;
    let pdfText = "";
    try {
      ({ pages, text: pdfText } = await inspectPdf(bytes));
    } catch {
      await failToPerson("received", "This PDF is damaged or password-protected and could not be opened.", "unreadable pdf");
      return;
    }
    if (pages > MAX_PAGES) {
      await failToPerson("received", `This PDF has ${pages} pages. Anything over ${MAX_PAGES} pages is sent to a person.`, "too many pages");
      return;
    }
    const isScan = pdfText.replace(/\s/g, "").length < 40;
    const sameFile = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM files f JOIN invoices i ON i.file_id = f.id WHERE f.sha256 = $1 AND i.id <> $2",
      [file.sha256, invoiceId],
    );
    await db.query("UPDATE runs SET is_scan = $2, pages = $3 WHERE id = $1", [runId, isScan, pages]);
    await emit(
      "received",
      "done",
      `${file.name}: ${plural(pages, "page")}, ${Math.max(1, Math.round(file.size / 1024))} KB. ${isScan ? "A scanned image with no selectable text, so it will be read from the picture." : "A digital PDF with selectable text."}${sameFile[0].n > 0 ? " This exact file has been submitted before." : ""}`,
      { pages, is_scan: isScan, size: file.size, seen_before: sameFile[0].n > 0 },
    );

    // ---- 2. Reading (the only step that uses a model) ----
    await emit("reading", "started", doing("reading"));
    let extraction: Extraction;
    let readBy = MODEL;
    try {
      // Rehearsal mode (off unless CLEARWAY_READER=rehearsal): sample invoices use
      // their known-correct reading instead of the model, so the rest of the
      // system can be exercised without credentials. It is labelled on screen.
      const [{ sample_key: sampleKey }] = await db.query<{ sample_key: string | null }>("SELECT sample_key FROM invoices WHERE id = $1", [invoiceId]);
      const spec = process.env.CLEARWAY_READER === "rehearsal" ? samples.find((x) => x.key === sampleKey) : undefined;
      // readChecked reads the document and checks the reading: against the
      // PDF's own text if it has any, or by reading a scan twice.
      const checked = spec
        ? { read: { extraction: perfectExtraction(spec), model: "rehearsal reading, no AI used", input_tokens: 0, output_tokens: 0, cost_usd: 0 as number | null, ms: 0 }, twice: null }
        : await readChecked(bytes, pdfText);
      const { read, twice } = checked;
      extraction = read.extraction;
      readBy = read.model;
      const check = spec ? (isScan ? null : verifyAgainstText(extraction, pdfText)) : "textCheck" in checked ? checked.textCheck : null;
      const fields = [extraction.vendor_name, extraction.invoice_number, extraction.invoice_date, extraction.po_number, extraction.total_cents];
      const missing = fields.filter((f) => f.value === null).length;
      const low = fields.filter((f) => f.value !== null && f.confidence === "low").length;
      await db.query(
        "UPDATE runs SET extraction = $2::jsonb, model = $3, input_tokens = $4, output_tokens = $5, cost_usd = $6 WHERE id = $1",
        [runId, JSON.stringify(extraction), read.model, read.input_tokens, read.output_tokens, read.cost_usd],
      );
      const bits = [
        spec
          ? `Rehearsal mode: no AI was called. Used the stored correct reading for this sample (${plural(extraction.lines.length, "line item")} and the header details).`
          : `Read ${plural(extraction.lines.length, "line item")} and the header details in ${(read.ms / 1000).toFixed(1)} s.`,
      ];
      if (missing) bits.push(`${plural(missing, "key detail")} could not be found.`);
      if (low) bits.push(`${plural(low, "key detail")} read with low confidence.`);
      if (check) {
        bits.push(
          check.notFound.length
            ? `Cross-check against the PDF's own text could not find: ${check.notFound.join(", ")}.`
            : `All ${check.checked} key values were found again in the PDF's own text.`,
        );
      } else if (twice) {
        bits.push(
          twice.disagreed.length
            ? `No text layer to check against, so the scan was read twice. The two readings disagreed on: ${twice.disagreed.join(", ")}. Those are marked low confidence.`
            : `No text layer to check against, so the scan was read twice. Both readings agreed on all ${twice.compared} key values.`,
        );
      } else {
        bits.push("No text layer to cross-check against, so confidence comes from the reading alone.");
      }
      if (extraction.notes) bits.push(`Note: ${extraction.notes}`);
      await emit("reading", "done", bits.join(" "), { model: read.model, input_tokens: read.input_tokens, output_tokens: read.output_tokens, cost_usd: read.cost_usd, ms: read.ms, extraction });
    } catch (e) {
      const msg = e instanceof ReaderError ? e.message : "The document could not be read.";
      await failToPerson("reading", `${msg} Sent to a person to enter by hand.`, e instanceof Error ? e.message : String(e));
      return;
    }

    await runRules(db, runId, invoiceId, extraction, emit, Date.now() - started, readBy);
  } catch (e) {
    await failToPerson("deciding", "Something went wrong while processing. Sent to a person.", e instanceof Error ? (e.stack ?? e.message) : String(e)).catch(() => {});
  }
}

/**
 * Stages 3 to 6: run the rules on a reading and save the decision. Used after
 * the AI has read a document, and again when a person corrects a value, so a
 * correction goes through exactly the same checks.
 */
async function runRules(db: Db, runId: string, invoiceId: string, extraction: Extraction, emit: Emit, ms: number, readBy: string): Promise<Evaluation> {
  // ---- 3 to 5. Rules. Plain code: same inputs, same answer, every time ----
  const { version, policy } = await currentPolicy(db);
  const ctx = await loadContext(db, policy);
  let result = evaluate(extraction, ctx, { invoice_id: invoiceId });

  for (const stage of ["checking", "matching", "comparing"] as Stage[]) {
    await emit(stage, "started", doing(stage));
    const rules = result.rules.filter((r) => r.stage === stage);
    const failed = rules.filter((r) => r.outcome === "fail");
    const ran = rules.filter((r) => r.outcome !== "skip");
    let summary: string;
    if (rules.length === 0 || ran.length === 0) summary = "Skipped, because an earlier check stopped the process.";
    else if (stage === "matching") summary = rules[0].message;
    else if (failed.length) summary = `${plural(failed.length, "problem")} found: ${failed.map((f) => f.title.toLowerCase()).join("; ")}.`;
    else summary = `All ${plural(ran.length, "check")} passed.`;
    await emit(stage, failed.length ? "failed" : "done", summary, { rules });
  }

  // ---- 6. Decision ----
  await emit("deciding", "started", doing("deciding"));
  if (result.decision.outcome === "approved" && result.po && result.amounts.base_cents !== null) {
    // Two invoices on the same PO must not both pass on a stale balance, so
    // the balance is re-read and updated inside one locked step.
    const base = result.amounts.base_cents;
    const poId = result.po.id;
    const stillFits = await db.tx(async (t) => {
      const [fresh] = await t.query<PurchaseOrder>("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [poId]);
      const allowed = Math.min(Math.round((fresh.amount_cents * policy.tolerance_pct) / 100), policy.tolerance_abs_cents);
      if (base - (fresh.amount_cents - fresh.billed_cents) > allowed) return false;
      // The same invoice sent twice at the same moment: the first to get here
      // is recorded as approved inside this locked step, so the second sees it.
      const vendorId = result.vendor?.id ?? null;
      const number = normaliseInvoiceNumber(extraction.invoice_number.value);
      const twin = await t.query("SELECT 1 FROM invoices WHERE id <> $1 AND vendor_id = $2 AND invoice_number_norm = $3 AND status = 'approved' LIMIT 1", [invoiceId, vendorId, number]);
      if (twin.length) return false;
      await t.query("UPDATE purchase_orders SET billed_cents = billed_cents + $2 WHERE id = $1", [poId, base]);
      await t.query("UPDATE invoices SET counted_on_po = true, vendor_id = $2, invoice_number = $3, invoice_number_norm = $4, status = 'approved' WHERE id = $1", [invoiceId, vendorId, extraction.invoice_number.value, number]);
      return true;
    });
    if (!stillFits) {
      const again = await loadContext(db, policy);
      result = evaluate(extraction, again, { invoice_id: invoiceId });
    }
  }
  await saveDecision(db, runId, invoiceId, extraction, result, version, ms, readBy);
  const d = result.decision;
  await emit("deciding", "done", `${d.headline}. ${d.reason}`, { decision: d, amounts: result.amounts, policy_version: version });
  return result;
}

async function saveDecision(db: Db, runId: string, invoiceId: string, ex: Extraction, result: Evaluation, policyVersion: number, ms: number, readBy: string) {
  const d = result.decision;
  await db.query(
    `UPDATE invoices SET vendor_id = $2, vendor_name = $3, invoice_number = $4, invoice_number_norm = $5, invoice_date = $6,
       po_id = $7, total_cents = $8, base_cents = $9, status = $10, owner = $11, rule_id = $12, reason = $13,
       processing_ms = $14, decided_at = now() WHERE id = $1`,
    [
      invoiceId, result.vendor?.id ?? null, result.vendor?.name ?? ex.vendor_name.value, ex.invoice_number.value,
      normaliseInvoiceNumber(ex.invoice_number.value), ex.invoice_date.value, result.po?.id ?? null,
      result.amounts.total_cents, result.amounts.base_cents, d.outcome, d.owner, d.rule_id, d.reason, ms,
    ],
  );
  await db.query("UPDATE runs SET status = 'done', evaluation = $2::jsonb, policy_version = $3, finished_at = now() WHERE id = $1", [
    runId, JSON.stringify(result), policyVersion,
  ]);
  await db.query("INSERT INTO audit_log (invoice_id, actor, action, note) VALUES ($1,'system',$2,$3)", [
    invoiceId, `Decided: ${d.outcome}`, `${d.reason} (policy version ${policyVersion}, read by ${readBy})`,
  ]);
}

/** A person resolves a held invoice, or overrides a decision. Always logged. */
export async function applyAction(invoiceId: string, input: { actor: string; action: "approve" | "reject" | "request_info"; note: string }): Promise<void> {
  const db = await getDb();
  await db.tx(async (t) => {
    const [inv] = await t.query<{ status: string; po_id: string | null; base_cents: number | null; counted_on_po: boolean; total_cents: number | null }>(
      "SELECT status, po_id, base_cents, counted_on_po, total_cents FROM invoices WHERE id = $1 FOR UPDATE",
      [invoiceId],
    );
    if (!inv) throw new Error("Invoice not found");
    const label = { clerk: "AP clerk", buyer: "Buyer", controller: "Controller" }[input.actor] ?? input.actor;
    if (input.action === "request_info") {
      await t.query("INSERT INTO audit_log (invoice_id, actor, action, note) VALUES ($1,$2,'Asked for information',$3)", [invoiceId, input.actor, input.note]);
      return;
    }
    if (input.action === "approve") {
      if (inv.po_id && inv.base_cents !== null && !inv.counted_on_po) {
        await t.query("UPDATE purchase_orders SET billed_cents = billed_cents + $2 WHERE id = $1", [inv.po_id, inv.base_cents]);
      }
      await t.query("UPDATE invoices SET status = 'approved', counted_on_po = true, resolution = $2 WHERE id = $1", [
        invoiceId, `Approved by ${label}${inv.status === "rejected" ? " (override)" : ""}: ${input.note}`,
      ]);
    } else {
      if (inv.po_id && inv.base_cents !== null && inv.counted_on_po) {
        await t.query("UPDATE purchase_orders SET billed_cents = billed_cents - $2 WHERE id = $1", [inv.po_id, inv.base_cents]);
      }
      await t.query("UPDATE invoices SET status = 'rejected', counted_on_po = false, resolution = $2 WHERE id = $1", [
        invoiceId, `Rejected by ${label}${inv.status === "approved" ? " (override)" : ""}: ${input.note}`,
      ]);
    }
    await t.query("INSERT INTO audit_log (invoice_id, actor, action, note) VALUES ($1,$2,$3,$4)", [
      invoiceId, input.actor, input.action === "approve" ? `Approved (was ${inv.status})` : `Rejected (was ${inv.status})`, input.note,
    ]);
  });
}

export interface Correction {
  vendor_name?: string;
  invoice_number?: string;
  invoice_date?: string;
  po_number?: string;
  /** Dollars, as typed. */
  total?: string;
}

const CORRECTION_LABEL: Record<keyof Correction, string> = {
  vendor_name: "vendor name",
  invoice_number: "invoice number",
  invoice_date: "invoice date",
  po_number: "PO number",
  total: "total",
};

/**
 * A person types in a value the reading missed or got wrong. The value is
 * marked as entered by a person, and the rules run again on the corrected
 * reading. The person supplies facts; the rules still make the decision.
 */
export async function applyCorrection(invoiceId: string, input: { actor: string; fields: Correction; note: string }): Promise<{ changed: string[] }> {
  const db = await getDb();
  const [row] = await db.query<{ run_id: string; extraction: Extraction | null; model: string | null; processing_ms: number | null; seq: number }>(
    `SELECT r.id AS run_id, r.extraction, r.model, i.processing_ms, (SELECT COALESCE(max(seq), 0) FROM run_events e WHERE e.run_id = r.id)::int AS seq
     FROM invoices i JOIN runs r ON r.id = i.latest_run_id WHERE i.id = $1`,
    [invoiceId],
  );
  if (!row?.extraction) throw new Error("There is no reading to correct for this invoice.");
  const ex = row.extraction;
  const label = { clerk: "AP clerk", buyer: "Buyer", controller: "Controller" }[input.actor] ?? input.actor;
  const changed: string[] = [];
  const notes: string[] = [];
  const set = <T extends string | number>(key: keyof Correction, field: Field<T>, value: T, show: (v: T | null) => string) => {
    if (field.value === value) return;
    notes.push(`${CORRECTION_LABEL[key]}: ${show(field.value)} changed to ${show(value)}`);
    changed.push(CORRECTION_LABEL[key]);
    Object.assign(field, { value, confidence: "high", source_text: `Entered by ${label}`, page: null, verified: null, agreed: undefined, corrected: true });
  };
  const text = (v: string | null) => (v === null ? "(empty)" : `"${v}"`);
  const f = input.fields;
  if (f.vendor_name?.trim()) set("vendor_name", ex.vendor_name, f.vendor_name.trim(), text);
  if (f.invoice_number?.trim()) set("invoice_number", ex.invoice_number, f.invoice_number.trim(), text);
  if (f.invoice_date?.trim()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.invoice_date.trim()) || Number.isNaN(Date.parse(f.invoice_date.trim()))) throw new Error("Enter the date as YYYY-MM-DD.");
    set("invoice_date", ex.invoice_date, f.invoice_date.trim(), text);
  }
  if (f.po_number?.trim()) set("po_number", ex.po_number, f.po_number.trim(), text);
  if (f.total?.trim()) {
    const dollars = Number(f.total.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(dollars) || dollars <= 0) throw new Error("Enter the total as a number, for example 1250.00.");
    set("total", ex.total_cents, Math.round(dollars * 100), (v) => (v === null ? "(empty)" : fmt(v)));
  }
  if (changed.length === 0) throw new Error("Nothing was changed. Edit at least one value.");

  // Two people saving a correction at the same moment must not both run the
  // rules: only the one that takes the invoice out of "hold" carries on.
  const claimed = await db.query("UPDATE invoices SET status = 'processing' WHERE id = $1 AND status = 'hold' AND resolution IS NULL RETURNING id", [invoiceId]);
  if (claimed.length === 0) throw new Error("Someone else has just changed this invoice. Reload the page and try again.");
  try {
    return await rerun();
  } catch (e) {
    await db.query("UPDATE invoices SET status = 'hold' WHERE id = $1 AND status = 'processing'", [invoiceId]);
    throw e;
  }

  async function rerun(): Promise<{ changed: string[] }> {
  await db.query("UPDATE runs SET extraction = $2::jsonb WHERE id = $1", [row.run_id, JSON.stringify(ex)]);
  await db.query("INSERT INTO audit_log (invoice_id, actor, action, note) VALUES ($1,$2,'Corrected the reading',$3)", [
    invoiceId, input.actor, `${notes.join("; ")}. ${input.note}`,
  ]);
  const emit = makeEmit(db, row.run_id, row.seq);
  await emit("reading", "done", `Corrected by ${label}: ${changed.join(", ")}. Everything else is as the AI read it. The checks below were run again on the corrected values.`, { extraction: ex, corrected: changed });
  await runRules(db, row.run_id, invoiceId, ex, emit, row.processing_ms ?? 0, `${row.model ?? MODEL}, with ${changed.join(", ")} entered by ${label}`);
  return { changed };
  }
}

export { fmt };
