// Read-side queries used by pages and API routes.

import { getDb } from "./db";
import type { Decision, Evaluation, Extraction, Policy, PurchaseOrder, RateCard, Vendor } from "./types";

export interface InvoiceRow {
  id: string;
  source: string;
  sample_key: string | null;
  file_name: string | null;
  latest_run_id: string | null;
  vendor_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  po_id: string | null;
  total_cents: number | null;
  status: string;
  owner: string | null;
  rule_id: string | null;
  reason: string | null;
  resolution: string | null;
  processing_ms: number | null;
  created_at: Date;
  cost_usd: number | null;
}

export interface RunEvent {
  seq: number;
  stage: string;
  status: "started" | "done" | "failed";
  summary: string;
  detail: Record<string, unknown> | null;
  at: Date;
}

export interface RunView {
  run: {
    id: string;
    status: string;
    policy_version: number | null;
    model: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | null;
    is_scan: boolean | null;
    pages: number | null;
    extraction: Extraction | null;
    evaluation: (Evaluation & { decision: Decision }) | null;
    error: string | null;
    started_at: Date | null;
    finished_at: Date | null;
  };
  invoice: InvoiceRow;
  events: RunEvent[];
  audit: { actor: string; action: string; note: string; at: Date }[];
}

const INVOICE_COLUMNS = `i.id, i.source, i.sample_key, i.file_name, i.latest_run_id, i.vendor_name, i.invoice_number, i.invoice_date,
  i.po_id, i.total_cents, i.status, i.owner, i.rule_id, i.reason, i.resolution, i.processing_ms, i.created_at, r.cost_usd`;

/**
 * A run whose server was cut off never reports back. After six minutes with
 * no result it is marked failed and its invoice goes to a person, so nothing
 * sits at "processing" for ever.
 */
async function sweepStaleRuns(db: Awaited<ReturnType<typeof getDb>>): Promise<void> {
  const stale = await db.query<{ invoice_id: string }>(
    `UPDATE runs SET status = 'failed', error = 'timed out', finished_at = now()
     WHERE status IN ('queued','running') AND created_at < now() - interval '6 minutes' RETURNING invoice_id`,
  );
  for (const { invoice_id } of stale) {
    await db.query(
      "UPDATE invoices SET status = 'hold', owner = 'clerk', rule_id = 'unreadable', reason = COALESCE(reason, 'Processing did not finish. Sent to a person.') WHERE id = $1 AND status = 'processing'",
      [invoice_id],
    );
  }
}

export async function getRunView(runId: string): Promise<RunView | null> {
  const db = await getDb();
  await sweepStaleRuns(db);
  const runs = await db.query<RunView["run"] & { invoice_id: string }>("SELECT * FROM runs WHERE id = $1", [runId]);
  if (runs.length === 0) return null;
  const run = runs[0];
  // The stored error is for debugging on the server, not for visitors.
  if (run.error) run.error = "failed";
  const [[invoice], events, audit] = await Promise.all([
    db.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices i LEFT JOIN runs r ON r.id = i.latest_run_id WHERE i.id = $1`, [run.invoice_id]),
    db.query<RunEvent>("SELECT seq, stage, status, summary, detail, at FROM run_events WHERE run_id = $1 ORDER BY seq", [runId]),
    db.query<RunView["audit"][number]>("SELECT actor, action, note, at FROM audit_log WHERE invoice_id = $1 ORDER BY id", [run.invoice_id]),
  ]);
  return { run, invoice, events, audit };
}

export async function getSeedInvoice(id: string): Promise<{ invoice: InvoiceRow; audit: RunView["audit"] } | null> {
  const db = await getDb();
  const rows = await db.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices i LEFT JOIN runs r ON r.id = i.latest_run_id WHERE i.id = $1`, [id]);
  if (rows.length === 0) return null;
  const audit = await db.query<RunView["audit"][number]>("SELECT actor, action, note, at FROM audit_log WHERE invoice_id = $1 ORDER BY id", [id]);
  return { invoice: rows[0], audit };
}

export async function listInvoices(limit = 200): Promise<InvoiceRow[]> {
  const db = await getDb();
  await sweepStaleRuns(db);
  return db.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices i LEFT JOIN runs r ON r.id = i.latest_run_id ORDER BY i.created_at DESC LIMIT $1`, [limit]);
}

export interface Metrics {
  total: number;
  approved_auto: number;
  held_open: number;
  rejected: number;
  value_held_cents: number;
  value_approved_cents: number;
  avg_seconds: number | null;
  avg_cost_usd: number | null;
  live_runs: number;
}

export async function getMetrics(): Promise<Metrics> {
  const db = await getDb();
  const [m] = await db.query<Metrics>(`
    SELECT
      count(*) FILTER (WHERE i.status <> 'processing')::int AS total,
      count(*) FILTER (WHERE i.status = 'approved' AND i.resolution IS NULL)::int AS approved_auto,
      count(*) FILTER (WHERE i.status = 'hold' AND i.resolution IS NULL)::int AS held_open,
      count(*) FILTER (WHERE i.status = 'rejected')::int AS rejected,
      COALESCE(sum(i.total_cents) FILTER (WHERE i.status IN ('hold','rejected')), 0)::int AS value_held_cents,
      COALESCE(sum(i.total_cents) FILTER (WHERE i.status = 'approved'), 0)::int AS value_approved_cents,
      (avg(i.processing_ms) FILTER (WHERE i.processing_ms IS NOT NULL) / 1000.0)::float8 AS avg_seconds,
      (avg(r.cost_usd) FILTER (WHERE r.cost_usd IS NOT NULL))::float8 AS avg_cost_usd,
      count(*) FILTER (WHERE i.source <> 'seed')::int AS live_runs
    FROM invoices i LEFT JOIN runs r ON r.id = i.latest_run_id`);
  return m;
}

export async function getReference(): Promise<{ vendors: Vendor[]; pos: PurchaseOrder[]; rateCards: RateCard[] }> {
  const db = await getDb();
  const [vendors, pos, rateCards] = await Promise.all([
    db.query<Vendor>("SELECT * FROM vendors ORDER BY name"),
    db.query<PurchaseOrder>("SELECT * FROM purchase_orders ORDER BY id"),
    db.query<RateCard>("SELECT * FROM rate_cards ORDER BY vendor_id"),
  ]);
  return { vendors, pos, rateCards };
}

export async function getPolicyVersions(): Promise<{ version: number; policy: Policy; created_by: string; note: string; created_at: Date }[]> {
  const db = await getDb();
  return db.query("SELECT version, policy, created_by, note, created_at FROM policy_versions ORDER BY version DESC");
}
