// Shared types. All money is held as whole cents (integers) so sums are exact.

export type Confidence = "high" | "medium" | "low";

export interface Field<T> {
  value: T | null;
  confidence: Confidence;
  /** The exact text on the document this value was read from. */
  source_text: string | null;
  page: number | null;
  /** Set by our own check: could we find this value in the document text? */
  verified?: boolean | null;
  /** Scans are read twice. True when both readings gave the same value. */
  agreed?: boolean;
  /** True when a person typed this value in place of the reading. */
  corrected?: boolean;
}

export type LineCategory =
  | "linehaul"
  | "fuel_surcharge"
  | "detention"
  | "lumper"
  | "other_accessorial"
  | "service"
  | "parts"
  | "storage"
  | "other";

/** A labelled fact read off the document, with the text it was read from. */
export interface LabelledValue {
  label: string;
  value: string;
  source_text?: string | null;
}

export interface ExtractedLine {
  description: string;
  category: LineCategory;
  quantity: number | null;
  /** May carry a fraction of a cent: fuel is priced at $3.365 a gallon. */
  unit_price_cents: number | null;
  amount_cents: number | null;
  source_text: string | null;
}

export interface Extraction {
  document_type: "invoice" | "statement" | "other";
  vendor_name: Field<string>;
  invoice_number: Field<string>;
  invoice_date: Field<string>; // YYYY-MM-DD
  po_number: Field<string>;
  references: LabelledValue[];
  lines: ExtractedLine[];
  subtotal_cents: Field<number>;
  tax_cents: Field<number>;
  total_cents: Field<number>;
  tax_included_in_lines: boolean;
  bank_account_last4: Field<string>;
  notes: string | null;
  /** ISO code, for example USD. Null when the document shows no currency. */
  currency?: string | null;
  payment_terms?: string | null;
  due_date?: string | null;
  /** Any other labelled facts on the document that have no field of their own. */
  other_fields?: LabelledValue[];
}

export interface Vendor {
  id: string;
  name: string;
  category: string;
  status: string;
  bank_last4: string;
  /** The currency this vendor normally bills in. */
  currency: string;
}

export interface PurchaseOrder {
  id: string;
  vendor_id: string;
  description: string;
  ref: string;
  amount_cents: number;
  billed_cents: number;
}

export interface RateCard {
  vendor_id: string;
  detention_free_hours: number;
  detention_rate_cents: number;
  fuel_surcharge_max_pct: number;
  lumper_max_cents: number;
}

export interface Policy {
  tolerance_pct: number;
  tolerance_abs_cents: number;
  duplicate_window_days: number;
  max_invoice_age_days: number;
  arithmetic_tolerance_cents: number;
  second_approval_over_cents: number;
}

export interface PriorInvoice {
  id: string;
  run_id: string | null;
  vendor_id: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  total_cents: number | null;
  po_id: string | null;
  status: string;
}

export type Owner = "clerk" | "buyer" | "controller";
export type Stage = "received" | "reading" | "checking" | "matching" | "comparing" | "deciding";
export type RuleOutcome = "pass" | "warn" | "fail" | "skip";

export interface RuleResult {
  id: string;
  stage: Stage;
  title: string;
  outcome: RuleOutcome;
  /** What a failure leads to. Only set when outcome is "fail". */
  severity?: "hold" | "reject";
  owner?: Owner;
  /** Plain-English finding with the real numbers in it. */
  message: string;
  /** Extraction fields this rule looked at, for click-to-source. */
  fields?: string[];
  data?: Record<string, unknown>;
}

export interface Decision {
  outcome: "approved" | "hold" | "rejected";
  owner: Owner | null;
  rule_id: string | null;
  headline: string;
  reason: string;
  also: string[];
  next_step: string;
  /** For a hold where part of the invoice is fine: what could be paid now. */
  suggested_payment_cents: number | null;
  draft_message: { to: string; subject: string; body: string } | null;
}

export interface Amounts {
  total_cents: number | null;
  tax_cents: number;
  accessorial_cents: number;
  accessorial_allowed_cents: number;
  accessorial_disputed_cents: number;
  /** What counts against the purchase order: total less tax and accessorials. */
  base_cents: number | null;
  /** Set when the invoice was not in US dollars: what was billed and the rate used. */
  original?: { currency: string; total_cents: number | null; usd_per_unit: number; as_of: string };
}

export interface FxRate {
  usd_per_unit: number;
  as_of: string;
}

export interface Evaluation {
  rules: RuleResult[];
  vendor: Vendor | null;
  po: PurchaseOrder | null;
  po_method: "printed" | "inferred" | null;
  amounts: Amounts;
  decision: Decision;
}

export interface RuleContext {
  vendors: Vendor[];
  pos: PurchaseOrder[];
  rateCards: RateCard[];
  history: PriorInvoice[];
  policy: Policy;
  /** A dated table of rates per currency (US dollars per one unit), set by finance. */
  fx: Record<string, FxRate[]>;
  /** YYYY-MM-DD */
  today: string;
}
