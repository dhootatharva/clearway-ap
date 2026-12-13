// One small database interface with two back ends:
//   - DATABASE_URL set  -> a real Postgres server (used when hosted)
//   - otherwise         -> PGlite, Postgres running inside this process and
//                          saved to .data/, so local development needs no setup
// Both speak the same SQL, so the rest of the app does not know which is in use.

import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { seedHistory, seedPolicy, seedPos, seedRateCards, seedVendors } from "./fixtures";
import { normaliseInvoiceNumber, toCents } from "./money";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run several statements as one all-or-nothing step. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

interface Backend extends Db {
  exec(sql: string): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS vendors (
  id text PRIMARY KEY, name text NOT NULL, category text NOT NULL,
  status text NOT NULL, bank_last4 text NOT NULL
);
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'USD';
CREATE TABLE IF NOT EXISTS purchase_orders (
  id text PRIMARY KEY, vendor_id text NOT NULL REFERENCES vendors(id),
  description text NOT NULL, ref text NOT NULL DEFAULT '',
  amount_cents integer NOT NULL, billed_cents integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rate_cards (
  vendor_id text PRIMARY KEY REFERENCES vendors(id),
  detention_free_hours double precision NOT NULL, detention_rate_cents integer NOT NULL,
  fuel_surcharge_max_pct double precision NOT NULL, lumper_max_cents integer NOT NULL
);
CREATE TABLE IF NOT EXISTS policy_versions (
  version serial PRIMARY KEY, policy jsonb NOT NULL,
  created_by text NOT NULL, note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS files (
  id text PRIMARY KEY, name text NOT NULL, sha256 text NOT NULL,
  size integer NOT NULL, bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS invoices (
  id text PRIMARY KEY,
  source text NOT NULL,              -- upload | sample | seed
  sample_key text,
  file_id text REFERENCES files(id),
  file_name text,
  latest_run_id text,
  vendor_id text, vendor_name text,
  invoice_number text, invoice_number_norm text,
  invoice_date text, po_id text,
  total_cents integer, base_cents integer,
  status text NOT NULL,              -- processing | approved | hold | rejected | failed
  owner text, rule_id text, reason text,
  resolution text,                   -- what a person decided, once they have
  counted_on_po boolean NOT NULL DEFAULT false,
  processing_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS invoices_vendor_number ON invoices (vendor_id, invoice_number_norm);
CREATE INDEX IF NOT EXISTS invoices_created ON invoices (created_at DESC);
-- One row per run started. The demo reset leaves this alone, so resetting
-- the demo cannot be used to get round the hourly and daily limits.
CREATE TABLE IF NOT EXISTS run_ledger (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS runs (
  id text PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices(id),
  status text NOT NULL,              -- queued | running | done | failed
  policy_version integer, model text,
  input_tokens integer, output_tokens integer, cost_usd double precision,
  is_scan boolean, pages integer,
  extraction jsonb, evaluation jsonb, error text,
  started_at timestamptz, finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS run_events (
  id serial PRIMARY KEY, run_id text NOT NULL REFERENCES runs(id),
  seq integer NOT NULL, stage text NOT NULL,
  status text NOT NULL,              -- started | done | failed
  summary text NOT NULL, detail jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id serial PRIMARY KEY, invoice_id text NOT NULL REFERENCES invoices(id),
  actor text NOT NULL, action text NOT NULL, note text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now()
);
`;

export const newId = (prefix: string): string => `${prefix}_${randomBytes(6).toString("hex")}`;

async function pgliteBackend(): Promise<Backend> {
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.CLEARWAY_DATA_DIR ?? path.join(process.cwd(), ".data", "pg");
  mkdirSync(path.dirname(dir), { recursive: true });
  const pg = new PGlite(dir);
  await pg.waitReady;
  // PGlite is a single connection, so a transaction owns it until it ends.
  const wrap = (q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }): Db => ({
    query: async <T,>(sql: string, params: unknown[] = []) => (await q.query(sql, params)).rows as T[],
    tx: async () => {
      throw new Error("Nested transactions are not supported");
    },
  });
  return {
    query: async <T,>(sql: string, params: unknown[] = []) => (await pg.query(sql, params)).rows as T[],
    tx: <T,>(fn: (db: Db) => Promise<T>) => pg.transaction((t) => fn(wrap(t as never))) as Promise<T>,
    exec: async (sql: string) => {
      await pg.exec(sql);
    },
  };
}

async function postgresBackend(url: string): Promise<Backend> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5, ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false } });
  // An idle connection the host has dropped must not take the server down.
  pool.on("error", () => {});
  return {
    query: async <T,>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    tx: async <T,>(fn: (db: Db) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({
          query: async <R,>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as R[],
          tx: async () => {
            throw new Error("Nested transactions are not supported");
          },
        });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    exec: async (sql: string) => {
      await pool.query(sql);
    },
  };
}

async function seedReferenceData(db: Db): Promise<void> {
  for (const v of seedVendors) {
    await db.query("INSERT INTO vendors (id, name, category, status, bank_last4, currency) VALUES ($1,$2,$3,$4,$5,$6)", [v.id, v.name, v.category, v.status, v.bank_last4, v.currency]);
  }
  for (const p of seedPos) {
    await db.query("INSERT INTO purchase_orders (id, vendor_id, description, ref, amount_cents, billed_cents) VALUES ($1,$2,$3,$4,$5,$6)", [p.id, p.vendor_id, p.description, p.ref, p.amount_cents, p.billed_cents]);
  }
  for (const r of seedRateCards) {
    await db.query("INSERT INTO rate_cards (vendor_id, detention_free_hours, detention_rate_cents, fuel_surcharge_max_pct, lumper_max_cents) VALUES ($1,$2,$3,$4,$5)", [r.vendor_id, r.detention_free_hours, r.detention_rate_cents, r.fuel_surcharge_max_pct, r.lumper_max_cents]);
  }
  await db.query("INSERT INTO policy_versions (policy, created_by, note) VALUES ($1::jsonb, $2, $3)", [JSON.stringify(seedPolicy), "controller", "Starting policy"]);
  for (const [i, h] of seedHistory.entries()) {
    const vendor = seedVendors.find((v) => v.id === h.vendor_id)!;
    const x = h as typeof h & { owner?: string; rule?: string; reason?: string; resolved?: string };
    await db.query(
      `INSERT INTO invoices (id, source, vendor_id, vendor_name, invoice_number, invoice_number_norm, invoice_date, po_id,
         total_cents, base_cents, status, owner, rule_id, reason, resolution, counted_on_po, processing_ms, created_at, decided_at)
       VALUES ($1,'seed',$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14,$15,
         now() - ($16 || ' days')::interval, now() - ($16 || ' days')::interval)`,
      [
        `seed_${i + 1}`, h.vendor_id, vendor.name, h.invoice_number, normaliseInvoiceNumber(h.invoice_number), h.date, h.po_id,
        toCents(h.total), h.outcome, x.owner ?? null, x.rule ?? null,
        x.reason ?? (h.outcome === "approved" ? "Every check passed." : null), x.resolved ?? null,
        h.outcome === "approved", h.secs * 1000, String(h.days_ago),
      ],
    );
  }
}

async function init(): Promise<Backend> {
  const url = process.env.DATABASE_URL;
  const backend = url ? await postgresBackend(url) : await pgliteBackend();
  await backend.exec(SCHEMA);
  const rows = await backend.query<{ n: number }>("SELECT count(*)::int AS n FROM vendors");
  if (rows[0].n === 0) await backend.tx(seedReferenceData);
  return backend;
}

// Keep one connection across hot reloads in development.
const holder = globalThis as unknown as { __clearwayDb?: Promise<Backend> };

export function getDb(): Promise<Db> {
  if (!holder.__clearwayDb) {
    holder.__clearwayDb = init().catch((e) => {
      holder.__clearwayDb = undefined;
      throw e;
    });
  }
  return holder.__clearwayDb;
}

/** Wipe everything and restore the starting data. Used by the demo reset. */
export async function resetDemoData(): Promise<void> {
  const db = (await getDb()) as Backend;
  // One transaction, so nobody ever sees the tables empty.
  await db.tx(async (t) => {
    await t.query("TRUNCATE audit_log, run_events, runs, invoices, files, policy_versions, rate_cards, purchase_orders, vendors RESTART IDENTITY CASCADE");
    await seedReferenceData(t);
  });
}
