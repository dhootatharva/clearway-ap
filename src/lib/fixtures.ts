// Turns data/seed.json into the shapes the app uses. Also builds a "perfect
// reading" of each sample invoice, used only by tests and the accuracy check
// as the expected answer. The live app never uses perfectExtraction.

import seed from "../../data/seed.json";
import { toCents, toRateCents } from "./money";
import type { Extraction, Field, LineCategory, Policy, PriorInvoice, FxRate, PurchaseOrder, RateCard, RuleContext, Vendor } from "./types";

export type SampleSpec = (typeof seed.invoices)[number];
export const samples: SampleSpec[] = seed.invoices;
export const company = seed.company;

export const seedVendors: Vendor[] = seed.vendors.map((v) => ({
  id: v.id,
  name: v.name,
  category: v.category,
  status: v.status,
  bank_last4: v.bank_last4,
  currency: v.currency,
}));

export const seedFx: Record<string, FxRate[]> = seed.fx_rates;

export const seedPos: PurchaseOrder[] = seed.purchase_orders.map((p) => ({
  id: p.id,
  vendor_id: p.vendor_id,
  description: p.description,
  ref: p.ref,
  amount_cents: toCents(p.amount),
  billed_cents: toCents(p.billed),
}));

export const seedRateCards: RateCard[] = seed.rate_cards.map((r) => ({
  vendor_id: r.vendor_id,
  detention_free_hours: r.detention_free_hours,
  detention_rate_cents: toCents(r.detention_rate),
  fuel_surcharge_max_pct: r.fuel_surcharge_max_pct,
  lumper_max_cents: toCents(r.lumper_max),
}));

export const seedPolicy: Policy = {
  tolerance_pct: seed.policy.tolerance_pct,
  tolerance_abs_cents: toCents(seed.policy.tolerance_abs),
  duplicate_window_days: seed.policy.duplicate_window_days,
  max_invoice_age_days: seed.policy.max_invoice_age_days,
  arithmetic_tolerance_cents: toCents(seed.policy.arithmetic_tolerance),
  second_approval_over_cents: toCents(seed.policy.second_approval_over),
};

export const seedHistory = seed.history;

export const seedPriorInvoices: PriorInvoice[] = seed.history.map((h, i) => ({
  id: `seed_${i + 1}`,
  run_id: null,
  vendor_id: h.vendor_id,
  invoice_number: h.invoice_number,
  invoice_date: h.date,
  total_cents: toCents(h.total),
  po_id: h.po_id,
  status: h.outcome,
}));

export function seedContext(today = "2026-12-10"): RuleContext {
  return {
    vendors: seedVendors,
    pos: seedPos.map((p) => ({ ...p })),
    rateCards: seedRateCards,
    history: seedPriorInvoices.map((h) => ({ ...h })),
    policy: { ...seedPolicy },
    fx: seedFx,
    today,
  };
}

function f<T>(value: T | null): Field<T> {
  return { value, confidence: value === null ? "low" : "high", source_text: value === null ? null : String(value), page: value === null ? null : 1 };
}

export function perfectExtraction(spec: SampleSpec): Extraction {
  const s = spec as SampleSpec & {
    vendor_name?: string;
    bank_last4?: string;
    statement?: boolean;
    smudge?: string[];
    tax?: number;
    subtotal?: number | null;
  };
  const vendor = seed.vendors.find((v) => v.id === s.vendor_id);
  const smudged = new Set(s.smudge ?? []);
  return {
    document_type: s.statement ? "statement" : "invoice",
    vendor_name: f(s.vendor_name ?? vendor?.name ?? null),
    invoice_number: f(s.invoice_number || null),
    invoice_date: f(s.date),
    po_number: f(s.po_number ?? null),
    references: s.refs.map(([label, value]) => ({ label, value })),
    lines: s.lines.map((l) => ({
      description: l.desc,
      category: l.category as LineCategory,
      quantity: l.qty,
      unit_price_cents: toRateCents(l.unit_price),
      amount_cents: toCents(l.amount),
      source_text: l.desc,
    })),
    subtotal_cents: f(s.subtotal === null || s.subtotal === undefined ? null : toCents(s.subtotal)),
    tax_cents: f(s.tax ? toCents(s.tax) : null),
    total_cents: f(smudged.has("total") ? null : toCents(s.total)),
    tax_included_in_lines: s.key === "bundled",
    bank_account_last4: f(s.bank_last4 ?? vendor?.bank_last4 ?? null),
    notes: null,
    currency: (s as { currency?: string }).currency ?? "USD",
    payment_terms: (s as { terms?: string }).terms ?? null,
    due_date: null,
    other_fields: [],
  };
}
