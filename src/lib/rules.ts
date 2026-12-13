// The rules engine. Pure functions: the same extraction, reference data and
// policy always give the same decision. No model is called from this file.

import { daysBetween, fmt, fmtIn, normaliseInvoiceNumber, normaliseName, pct, plural, squash } from "./money";
import type {
  Amounts,
  Decision,
  Evaluation,
  ExtractedLine,
  Extraction,
  Field,
  FxRate,
  Owner,
  PriorInvoice,
  PurchaseOrder,
  RuleContext,
  RuleResult,
  Vendor,
} from "./types";

const ACCESSORIAL = new Set(["fuel_surcharge", "detention", "lumper", "other_accessorial"]);

/** Order in which a failing rule becomes the headline reason. Rejections first. */
const PRIORITY = [
  "vendor",
  "bank_details",
  "document_type",
  "currency",
  "required_fields",
  "arithmetic",
  "invoice_date",
  "po_match",
  "duplicate",
  "accessorials",
  "po_amount",
  "second_approval",
];

export function findVendor(name: string | null, vendors: Vendor[]): Vendor | null {
  const n = normaliseName(name);
  if (!n) return null;
  const exact = vendors.find((v) => normaliseName(v.name) === n);
  if (exact) return exact;
  // Allow "Ridgeline Carriers" for "Ridgeline Carriers LLC Dallas" and similar.
  const partial = vendors.filter((v) => {
    const vn = normaliseName(v.name);
    // One name must begin with the other. A stray word that merely appears
    // in a vendor's name ("Transport", "Atlas") is not a match.
    return vn.length >= 6 && n.length >= 6 && (n.startsWith(vn) || vn.startsWith(n));
  });
  return partial.length === 1 ? partial[0] : null;
}

function sumLines(lines: ExtractedLine[], keep: (l: ExtractedLine) => boolean = () => true): number {
  return lines.filter(keep).reduce((s, l) => s + (l.amount_cents ?? 0), 0);
}

/**
 * The reader labels each line, but a wrong label must not let an extra charge
 * skip its contract check. So obvious words in the description win over the
 * label: a line that says "detention" is treated as detention whatever it was
 * labelled.
 */
export function lineCategory(line: ExtractedLine): ExtractedLine["category"] {
  const d = line.description.toLowerCase();
  if (/\bdetention\b|\bwaiting time\b|\bwait time\b|\bdemurrage\b/.test(d)) return "detention";
  if (/\bfuel\s+sur|\bfsc\b/.test(d)) return "fuel_surcharge";
  if (/\blumper\b/.test(d)) return "lumper";
  return line.category;
}

function hoursFrom(line: ExtractedLine): number | null {
  const m = line.description.match(/(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\b/i);
  if (m) return parseFloat(m[1]);
  return line.quantity;
}

interface AccessorialFinding {
  label: string;
  billed_cents: number;
  allowed_cents: number;
  explanation: string;
}

function checkAccessorials(ex: Extraction, vendor: Vendor | null, ctx: RuleContext): AccessorialFinding[] {
  const card = vendor ? ctx.rateCards.find((r) => r.vendor_id === vendor.id) : undefined;
  const linehaul = sumLines(ex.lines, (l) => lineCategory(l) === "linehaul");
  const findings: AccessorialFinding[] = [];
  // A contract limit is for the whole invoice. Splitting a surcharge over
  // several lines must not get each line its own allowance.
  let fuelUsed = 0;
  let lumperUsed = 0;
  for (const raw of ex.lines) {
    const line = { ...raw, category: lineCategory(raw) };
    if (!ACCESSORIAL.has(line.category)) continue;
    // "Other add-on" only means something on a freight move. On an invoice
    // with no linehaul (a terminal, a workshop) it is an ordinary charge and
    // counts against the purchase order like any other line.
    if (line.category === "other_accessorial" && linehaul === 0) continue;
    const billed = line.amount_cents ?? 0;
    if (!card) {
      findings.push({
        label: line.description,
        billed_cents: billed,
        allowed_cents: 0,
        explanation: `${fmt(billed)} billed, but there is no contract rate card on file for this vendor.`,
      });
      continue;
    }
    if (line.category === "fuel_surcharge") {
      const cap = Math.round((linehaul * card.fuel_surcharge_max_pct) / 100);
      const rate = linehaul > 0 ? (billed / linehaul) * 100 : 0;
      const allowed = Math.max(0, Math.min(billed, cap - fuelUsed));
      fuelUsed += allowed;
      if (allowed < billed && billed <= cap) {
        findings.push({ label: "Fuel surcharge", billed_cents: billed, allowed_cents: allowed, explanation: `Fuel surcharge ${fmt(billed)} is billed on more than one line. Together they are over the contract limit of ${pct(card.fuel_surcharge_max_pct)} of linehaul (${fmt(cap)}).` });
        continue;
      }
      findings.push({
        label: "Fuel surcharge",
        billed_cents: billed,
        allowed_cents: allowed,
        explanation:
          billed <= cap
            ? `Fuel surcharge ${fmt(billed)} is ${pct(rate)} of the ${fmt(linehaul)} linehaul. Contract allows up to ${pct(card.fuel_surcharge_max_pct)}.`
            : `Fuel surcharge ${fmt(billed)} is ${pct(rate)} of the ${fmt(linehaul)} linehaul. Contract allows up to ${pct(card.fuel_surcharge_max_pct)} (${fmt(cap)}). Over by ${fmt(billed - cap)}.`,
      });
    } else if (line.category === "detention") {
      const hours = hoursFrom(line);
      if (hours === null) {
        findings.push({
          label: "Detention",
          billed_cents: billed,
          allowed_cents: 0,
          explanation: `Detention ${fmt(billed)} billed, but the number of hours is not stated, so it cannot be checked against the contract.`,
        });
        continue;
      }
      const billable = Math.max(0, hours - card.detention_free_hours);
      const cap = Math.round(billable * card.detention_rate_cents);
      const allowed = Math.min(billed, cap);
      const working = `Contract allows ${billable} billable ${billable === 1 ? "hr" : "hrs"} (${hours} less ${card.detention_free_hours} free) at ${fmt(card.detention_rate_cents)} = ${fmt(cap)}.`;
      findings.push({
        label: "Detention",
        billed_cents: billed,
        allowed_cents: allowed,
        explanation:
          billed <= cap
            ? `Detention ${fmt(billed)} for ${hours} hrs. ${working}`
            : `Detention ${fmt(billed)} billed for ${hours} hrs. ${working} Over by ${fmt(billed - cap)}.`,
      });
    } else if (line.category === "lumper") {
      const allowed = Math.max(0, Math.min(billed, card.lumper_max_cents - lumperUsed));
      lumperUsed += allowed;
      if (allowed < billed && billed <= card.lumper_max_cents) {
        findings.push({ label: "Lumper fee", billed_cents: billed, allowed_cents: allowed, explanation: `Lumper fee ${fmt(billed)} is billed on more than one line. Together they are over the contract limit of ${fmt(card.lumper_max_cents)}.` });
        continue;
      }
      findings.push({
        label: "Lumper fee",
        billed_cents: billed,
        allowed_cents: allowed,
        explanation:
          billed <= card.lumper_max_cents
            ? `Lumper fee ${fmt(billed)} is within the contract limit of ${fmt(card.lumper_max_cents)}.`
            : `Lumper fee ${fmt(billed)} is over the contract limit of ${fmt(card.lumper_max_cents)} by ${fmt(billed - card.lumper_max_cents)}.`,
      });
    } else {
      findings.push({
        label: line.description,
        billed_cents: billed,
        allowed_cents: 0,
        explanation: `"${line.description}" (${fmt(billed)}) is not a charge type covered by the contract rate card.`,
      });
    }
  }
  return findings;
}

/** Which currency the invoice is in, and how to turn it into US dollars. */
function currencyOf(ex: Extraction, vendor: Vendor | null, ctx: RuleContext): { code: string; printed: boolean; rate: FxRate | null; problem: string | null } {
  const printed = ex.currency ?? null;
  const expected = vendor?.currency ?? "USD";
  // A bare "$" does not say which dollar, so the vendor record settles it.
  const code = printed ?? expected;
  if (code === "USD") return { code, printed: printed !== null, rate: null, problem: null };
  if (printed && vendor && printed !== expected) {
    return { code, printed: true, rate: null, problem: `This invoice is in ${printed}, but ${vendor.name} is set up to bill in ${expected}. The amounts were not converted or compared.` };
  }
  // The rate in force on the invoice date: the latest one dated on or before
  // it. Looked up in a stored table, never fetched, so the same invoice gives
  // the same dollar amount whenever it is processed or re-checked.
  const on = ex.invoice_date.value && !Number.isNaN(Date.parse(ex.invoice_date.value)) ? ex.invoice_date.value : ctx.today;
  const rate = (ctx.fx[code] ?? []).filter((r) => r.as_of <= on).sort((a, b) => (a.as_of < b.as_of ? 1 : -1))[0];
  if (!rate) {
    return { code, printed: printed !== null, rate: null, problem: `This invoice is in ${code}, and finance has no ${code} exchange rate on file for ${on}. The amounts cannot be compared with the purchase order.` };
  }
  return { code, printed: printed !== null, rate, problem: null };
}

function convert(ex: Extraction, rate: number): Extraction {
  const c = (v: number | null) => (v === null ? null : Math.round(v * rate));
  const f = (x: Field<number>): Field<number> => ({ ...x, value: c(x.value) });
  return {
    ...ex,
    lines: ex.lines.map((l) => ({ ...l, unit_price_cents: l.unit_price_cents === null ? null : l.unit_price_cents * rate, amount_cents: c(l.amount_cents) })),
    subtotal_cents: f(ex.subtotal_cents),
    tax_cents: f(ex.tax_cents),
    total_cents: f(ex.total_cents),
  };
}

function poIdMatches(printed: string, id: string): boolean {
  const a = squash(printed).replace(/^PO/, "");
  const b = squash(id).replace(/^PO/, "");
  return a.length > 0 && a === b;
}

function toleranceFor(po: PurchaseOrder, ctx: RuleContext): number {
  return Math.min(Math.round((po.amount_cents * ctx.policy.tolerance_pct) / 100), ctx.policy.tolerance_abs_cents);
}

export function evaluate(ex: Extraction, ctx: RuleContext, self?: { invoice_id?: string }): Evaluation {
  const rules: RuleResult[] = [];
  const add = (r: RuleResult) => {
    rules.push(r);
    return r;
  };

  const vendor = findVendor(ex.vendor_name.value, ctx.vendors);
  // Purchase orders, rate cards and limits are in US dollars. An invoice in
  // another currency is converted once, here, and every comparison below
  // uses the dollar amounts. "ex" stays as printed.
  const money = currencyOf(ex, vendor, ctx);
  const usd = money.rate ? convert(ex, money.rate.usd_per_unit) : ex;
  const total = usd.total_cents.value;
  const tax = usd.tax_included_in_lines ? 0 : (usd.tax_cents.value ?? 0);
  const accessorials = checkAccessorials(usd, vendor, ctx);
  const accessorialTotal = accessorials.reduce((s, a) => s + a.billed_cents, 0);
  const accessorialAllowed = accessorials.reduce((s, a) => s + a.allowed_cents, 0);
  const amounts: Amounts = {
    total_cents: total,
    tax_cents: tax,
    accessorial_cents: accessorialTotal,
    accessorial_allowed_cents: accessorialAllowed,
    accessorial_disputed_cents: accessorialTotal - accessorialAllowed,
    base_cents: total === null ? null : total - tax - accessorialTotal,
    ...(money.rate ? { original: { currency: money.code, total_cents: ex.total_cents.value, usd_per_unit: money.rate.usd_per_unit, as_of: money.rate.as_of } } : {}),
  };
  let po: PurchaseOrder | null = null;
  let poMethod: "printed" | "inferred" | null = null;

  // ---------- Stage: checking the document ----------

  if (ex.document_type !== "invoice") {
    add({
      id: "document_type",
      stage: "checking",
      title: "Is this an invoice?",
      outcome: "fail",
      severity: "hold",
      owner: "clerk",
      message:
        ex.document_type === "statement"
          ? "This is an account statement, not an invoice. Nothing on it is payable by itself."
          : "This document does not look like an invoice.",
    });
    return finish(ex, ctx, rules, vendor, po, poMethod, amounts, accessorials);
  }
  add({ id: "document_type", stage: "checking", title: "Is this an invoice?", outcome: "pass", message: "Yes, this is an invoice." });

  if (money.problem) {
    add({ id: "currency", stage: "checking", title: "Currency", outcome: "fail", severity: "hold", owner: "clerk", message: money.problem, fields: ["total_cents"] });
  } else if (money.rate) {
    add({
      id: "currency",
      stage: "checking",
      title: "Currency",
      outcome: "warn",
      message: `Billed in ${money.code}${money.printed ? "" : ` (no code is printed; the vendor record says ${money.code})`}: ${fmtIn(ex.total_cents.value, money.code)}. Converted at 1 ${money.code} = ${money.rate.usd_per_unit} USD (finance rate in force from ${money.rate.as_of}) to ${fmt(total)}. The checks below use the dollar amounts.`,
      fields: ["total_cents"],
      data: { currency: money.code, usd_per_unit: money.rate.usd_per_unit, as_of: money.rate.as_of },
    });
  } else {
    add({
      id: "currency",
      stage: "checking",
      title: "Currency",
      outcome: "pass",
      message: money.printed ? "Amounts are in US dollars." : vendor ? `No currency code is printed. ${vendor.name} bills in US dollars.` : "No currency code is printed, so US dollars is assumed.",
    });
  }

  const required: [string, string, boolean][] = [
    ["vendor_name", "vendor name", ex.vendor_name.value === null],
    ["invoice_number", "invoice number", ex.invoice_number.value === null],
    ["invoice_date", "invoice date", ex.invoice_date.value === null],
    ["total_cents", "total", ex.total_cents.value === null],
  ];
  const missing = required.filter((r) => r[2]);
  const unsure: [string, string][] = [];
  // Every value a payment depends on must be read with confidence, not only
  // the invoice number and total.
  const mustBeSure: [string, string, { value: unknown; confidence: string }][] = [
    ["vendor_name", "vendor name", ex.vendor_name],
    ["invoice_number", "invoice number", ex.invoice_number],
    ["invoice_date", "invoice date", ex.invoice_date],
    ["po_number", "PO number", ex.po_number],
    ["total_cents", "total", ex.total_cents],
  ];
  for (const [key, label, field] of mustBeSure) {
    if (field.value !== null && field.confidence === "low") unsure.push([key, label]);
  }
  const notPayable = ex.total_cents.value !== null && ex.total_cents.value <= 0;
  if (missing.length || unsure.length || notPayable) {
    const parts: string[] = [];
    if (notPayable) parts.push("The total is zero or negative, so this is a credit note or a mistake, not an invoice to pay.");
    if (missing.length) parts.push(`Could not find: ${missing.map((m) => m[1]).join(", ")}.`);
    if (unsure.length) parts.push(`Not confident about: ${unsure.map((u) => u[1]).join(", ")}.`);
    add({
      id: "required_fields",
      stage: "checking",
      title: "Required details present",
      outcome: "fail",
      severity: "hold",
      owner: "clerk",
      message: `${parts.join(" ")} A person needs to read ${missing.length + unsure.length === 1 ? "this" : "these"} from the document. Nothing was guessed.`,
      fields: [...missing.map((m) => m[0]), ...unsure.map((u) => u[0])],
      data: { missing: missing.map((m) => m[1]), unsure: unsure.map((u) => u[1]) },
    });
  } else {
    add({
      id: "required_fields",
      stage: "checking",
      title: "Required details present",
      outcome: "pass",
      message: "Vendor, invoice number, date and total were all read clearly.",
      fields: ["vendor_name", "invoice_number", "invoice_date", "total_cents"],
    });
  }

  {
  // Arithmetic is checked on the amounts as printed, in the invoice's own
  // currency, so conversion rounding can never look like a maths error.
  const total = ex.total_cents.value;
  const tax = ex.tax_included_in_lines ? 0 : (ex.tax_cents.value ?? 0);
  const fmt = (c: number | null | undefined) => fmtIn(c, money.code);
  const lineSum = sumLines(ex.lines);
  if (total === null || ex.lines.length === 0) {
    add({
      id: "arithmetic",
      stage: "checking",
      title: "The numbers add up",
      outcome: "skip",
      message: total === null ? "Skipped: the total could not be read." : "Skipped: no line items were found.",
    });
  } else {
    const expected = lineSum + tax;
    const diff = total - expected;
    const sub = ex.subtotal_cents.value;
    const subDiff = sub === null ? 0 : sub - lineSum;
    const tol = ctx.policy.arithmetic_tolerance_cents;
    const working = tax > 0 ? `Lines ${fmt(lineSum)} + tax ${fmt(tax)} = ${fmt(expected)}` : `Lines add up to ${fmt(lineSum)}`;
    // Tax is paid on top of the purchase order, so it must look like tax.
    // No sales tax in North America is above 15%; 16% leaves room for rounding.
    const taxTooHigh = tax > 0 && lineSum > 0 && tax > lineSum * 0.16;
    // Each line must also be right in itself: quantity times rate.
    const badLine = ex.lines.find(
      (l) =>
        l.quantity !== null &&
        l.unit_price_cents !== null &&
        l.amount_cents !== null &&
        Math.abs(Math.round(l.quantity * l.unit_price_cents) - l.amount_cents) > Math.max(tol, 1),
    );
    if (taxTooHigh) {
      add({
        id: "arithmetic",
        stage: "checking",
        title: "The numbers add up",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `Tax of ${fmt(tax)} is ${pct((tax / lineSum) * 100)} of the ${fmt(lineSum)} charged, which is more than any sales tax rate. A person needs to check what this amount really is.`,
        fields: ["tax_cents"],
      });
    } else if (Math.abs(diff) <= tol && Math.abs(subDiff) <= tol && badLine) {
      add({
        id: "arithmetic",
        stage: "checking",
        title: "The numbers add up",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `On the line "${badLine.description}", ${badLine.quantity} at ${fmt(badLine.unit_price_cents)} should be ${fmt(Math.round(badLine.quantity! * badLine.unit_price_cents!))}, but ${fmt(badLine.amount_cents)} is billed.`,
        fields: ["total_cents"],
        data: { line: badLine.description },
      });
    } else if (Math.abs(diff) > tol || Math.abs(subDiff) > tol) {
      add({
        id: "arithmetic",
        stage: "checking",
        title: "The numbers add up",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message:
          Math.abs(diff) > tol
            ? `${working}, but the invoice total says ${fmt(total)}. Difference of ${fmt(Math.abs(diff))}.`
            : `Lines add up to ${fmt(lineSum)}, but the subtotal printed is ${fmt(sub)}.`,
        fields: ["total_cents", "subtotal_cents", "tax_cents"],
        data: { line_sum: lineSum, tax, total, difference: diff },
      });
    } else {
      add({
        id: "arithmetic",
        stage: "checking",
        title: "The numbers add up",
        outcome: "pass",
        message: `${working}, which matches the total of ${fmt(total)}.${ex.tax_included_in_lines ? " Tax is included in the line amounts." : ""}`,
        fields: ["total_cents"],
      });
    }
  }
  }

  if (!vendor) {
    add({
      id: "vendor",
      stage: "checking",
      title: "Vendor is approved",
      outcome: ex.vendor_name.value === null ? "skip" : "fail",
      // Only reject outright when the name was read clearly. A doubtful
      // reading that matches no vendor is more likely a misread than a stranger.
      severity: ex.vendor_name.confidence === "high" ? "reject" : "hold",
      owner: ex.vendor_name.confidence === "high" ? undefined : "clerk",
      message:
        ex.vendor_name.value === null
          ? "Skipped: the vendor name could not be read."
          : ex.vendor_name.confidence === "high"
            ? `"${ex.vendor_name.value}" is not on the approved vendor list. Invoices are only paid to vendors AP has set up.`
            : `The vendor name was read as "${ex.vendor_name.value}", without full confidence, and it matches no approved vendor. A person should check the name on the document.`,
      fields: ["vendor_name"],
    });
  } else if (vendor.status !== "approved") {
    add({
      id: "vendor",
      stage: "checking",
      title: "Vendor is approved",
      outcome: "fail",
      severity: "reject",
      message: `${vendor.name} is on file but its status is "${vendor.status}", not approved.`,
      fields: ["vendor_name"],
    });
  } else {
    add({
      id: "vendor",
      stage: "checking",
      title: "Vendor is approved",
      outcome: "pass",
      message: `${vendor.name} is an approved vendor (${vendor.category.toLowerCase()}).`,
      fields: ["vendor_name"],
    });
  }

  const last4 = ex.bank_account_last4.value?.replace(/\D/g, "").slice(-4) ?? null;
  if (vendor && ex.bank_account_last4.agreed === false) {
    add({
      id: "bank_details",
      stage: "checking",
      title: "Bank details match the vendor record",
      outcome: "fail",
      severity: "hold",
      owner: "controller",
      message: `The scan was read twice and the two readings gave different bank account numbers. The account on file for ${vendor.name} ends ${vendor.bank_last4}. Nothing is paid until a person has checked the account on the document.`,
      fields: ["bank_account_last4"],
    });
  } else if (!vendor || !last4) {
    add({
      id: "bank_details",
      stage: "checking",
      title: "Bank details match the vendor record",
      outcome: "skip",
      message: !vendor ? "Skipped: no approved vendor to compare against." : "No bank details are printed on this invoice.",
    });
  } else if (last4 !== vendor.bank_last4) {
    add({
      id: "bank_details",
      stage: "checking",
      title: "Bank details match the vendor record",
      outcome: "fail",
      // A changed account is how payment fraud usually arrives, but vendors do
      // change banks. So nothing is paid and nothing is thrown away: the
      // controller confirms by phone and then decides.
      severity: "hold",
      owner: "controller",
      message: `The invoice asks for payment to an account ending ${last4}. The account on file for ${vendor.name} ends ${vendor.bank_last4}. Changed bank details are a common sign of fraud, so nothing is paid until the change is confirmed with the vendor by phone.`,
      fields: ["bank_account_last4"],
    });
  } else {
    add({
      id: "bank_details",
      stage: "checking",
      title: "Bank details match the vendor record",
      outcome: "pass",
      message: `Account ending ${last4} matches the vendor record.`,
      fields: ["bank_account_last4"],
    });
  }

  const date = ex.invoice_date.value;
  if (!date) {
    add({ id: "invoice_date", stage: "checking", title: "Invoice date is sensible", outcome: "skip", message: "Skipped: the invoice date could not be read." });
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    // Without a real date the age and duplicate checks cannot work.
    add({
      id: "invoice_date",
      stage: "checking",
      title: "Invoice date is sensible",
      outcome: "fail",
      severity: "hold",
      owner: "clerk",
      message: `The invoice date was read as "${date}", which is not a date the checks can use. A person needs to enter it.`,
      fields: ["invoice_date"],
    });
  } else {
    const age = daysBetween(date, ctx.today);
    if (age < 0) {
      add({
        id: "invoice_date",
        stage: "checking",
        title: "Invoice date is sensible",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `The invoice is dated ${date}, which is ${plural(-age, "day")} in the future.`,
        fields: ["invoice_date"],
      });
    } else if (age > ctx.policy.max_invoice_age_days) {
      add({
        id: "invoice_date",
        stage: "checking",
        title: "Invoice date is sensible",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `The invoice is dated ${date}, ${age} days ago. Policy holds anything older than ${ctx.policy.max_invoice_age_days} days.`,
        fields: ["invoice_date"],
      });
    } else {
      add({
        id: "invoice_date",
        stage: "checking",
        title: "Invoice date is sensible",
        outcome: "pass",
        message: `Dated ${date}, ${age === 0 ? "today" : `${plural(age, "day")} ago`}.`,
        fields: ["invoice_date"],
      });
    }
  }

  // ---------- Stage: finding the purchase order ----------

  const printedPo = ex.po_number.value;
  if (!vendor) {
    add({ id: "po_match", stage: "matching", title: "Purchase order found", outcome: "skip", message: "Skipped: purchase orders are looked up by vendor, and the vendor is not approved." });
  } else if (printedPo) {
    const found = ctx.pos.find((p) => poIdMatches(printedPo, p.id));
    if (!found) {
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `The invoice quotes "${printedPo}", but no purchase order with that number exists.`,
        fields: ["po_number"],
      });
    } else if (found.vendor_id !== vendor.id) {
      const owner = ctx.vendors.find((v) => v.id === found.vendor_id);
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `The invoice quotes ${found.id}, but that purchase order was raised for ${owner?.name ?? "a different vendor"}, not ${vendor.name}.`,
        fields: ["po_number"],
      });
    } else {
      po = found;
      poMethod = "printed";
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "pass",
        message: `${found.id} is printed on the invoice and belongs to ${vendor.name}: ${found.description}.`,
        fields: ["po_number"],
        data: { po_id: found.id, method: "printed" },
      });
    }
  } else {
    // Look at every labelled value on the document, whichever list the
    // reader put it in: a unit or agreement number is a reference either way.
    const labelled = [...ex.references, ...(ex.other_fields ?? [])];
    const refs = labelled.map((r) => squash(r.value)).filter((r) => r.length >= 3);
    const base = amounts.base_cents;
    const candidates = ctx.pos
      .filter((p) => p.vendor_id === vendor.id && p.amount_cents - p.billed_cents > 0)
      .map((p) => {
        const ref = squash(p.ref);
        // The whole PO reference must appear. A short number that happens to
        // sit inside it (a mileage, a weight) is not a match.
        const refHit = ref.length >= 3 && refs.some((r) => r === ref || (ref.length >= 5 && r.includes(ref)));
        const remaining = p.amount_cents - p.billed_cents;
        const amountHit = base !== null && Math.abs(base - remaining) <= toleranceFor(p, ctx);
        return { po: p, refHit, amountHit, score: (refHit ? 2 : 0) + (amountHit ? 1 : 0) };
      })
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score);
    const best = candidates[0];
    const tied = best ? candidates.filter((c) => c.score === best.score) : [];
    if (!best) {
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `No PO number is printed, and no open purchase order for ${vendor.name} matches the references or the amount on this invoice.`,
        fields: ["po_number"],
      });
    } else if (tied.length > 1) {
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `No PO number is printed, and ${tied.length} open purchase orders fit equally well: ${tied.map((t) => `${t.po.id} (${t.po.description}, ${fmt(t.po.amount_cents - t.po.billed_cents)} left)`).join("; ")}. A person needs to choose.`,
        fields: ["po_number"],
        data: { candidates: tied.map((t) => t.po.id) },
      });
    } else if (!best.refHit) {
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `No PO number is printed. ${best.po.id} (${best.po.description}) fits on amount only, which is not enough to match automatically. Please confirm.`,
        fields: ["po_number"],
        data: { candidates: [best.po.id] },
      });
    } else {
      po = best.po;
      poMethod = "inferred";
      const refText = labelled.find((r) => {
        const s = squash(r.value);
        const pr = squash(best.po.ref);
        return s === pr || s.includes(pr) || pr.includes(s);
      });
      add({
        id: "po_match",
        stage: "matching",
        title: "Purchase order found",
        outcome: "warn",
        message: `No PO number is printed. Matched to ${best.po.id} (${best.po.description}) because the ${refText ? `${refText.label.toLowerCase()} "${refText.value}"` : "reference"} matches${best.amountHit ? " and the amount fits" : ""}.`,
        fields: ["po_number"],
        data: { po_id: best.po.id, method: "inferred" },
      });
    }
  }

  // ---------- Stage: comparing against history, contract and PO ----------

  const num = ex.invoice_number.value;
  if (!vendor || !num) {
    add({ id: "duplicate", stage: "comparing", title: "Not a duplicate", outcome: "skip", message: "Skipped: needs an approved vendor and an invoice number." });
  } else {
    const norm = normaliseInvoiceNumber(num);
    const earlier = ctx.history.filter(
      (h) => h.vendor_id === vendor.id && h.id !== self?.invoice_id && h.invoice_number && h.status !== "failed",
    );
    const same = (h: PriorInvoice) => squash(h.invoice_number) === squash(num);
    const exact = earlier.find((h) => same(h) && h.total_cents === total);
    const reused = earlier.find((h) => same(h) && h.total_cents !== total);
    const lookalike = earlier.find(
      (h) =>
        !same(h) &&
        normaliseInvoiceNumber(h.invoice_number) === norm &&
        norm.length > 0 &&
        h.total_cents === total &&
        (!h.invoice_date || !date || Math.abs(daysBetween(h.invoice_date, date)) <= ctx.policy.duplicate_window_days),
    );
    if (exact) {
      add({
        id: "duplicate",
        stage: "comparing",
        title: "Not a duplicate",
        outcome: "fail",
        severity: "reject",
        message: `Exact duplicate. Invoice ${exact.invoice_number} from ${vendor.name} for ${fmt(exact.total_cents)} is already on file (${statusWord(exact.status)}${exact.invoice_date ? `, dated ${exact.invoice_date}` : ""}).`,
        fields: ["invoice_number"],
        data: { original_invoice_id: exact.id, original_run_id: exact.run_id },
      });
    } else if (lookalike) {
      add({
        id: "duplicate",
        stage: "comparing",
        title: "Not a duplicate",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `Likely duplicate. This invoice is numbered "${num}"; invoice "${lookalike.invoice_number}" from ${vendor.name} for the same amount (${fmt(total)}) is already on file (${statusWord(lookalike.status)}${lookalike.invoice_date ? `, dated ${lookalike.invoice_date}` : ""}). The numbers differ only in formatting.`,
        fields: ["invoice_number"],
        data: { original_invoice_id: lookalike.id, original_run_id: lookalike.run_id, original_number: lookalike.invoice_number },
      });
    } else if (reused) {
      add({
        id: "duplicate",
        stage: "comparing",
        title: "Not a duplicate",
        outcome: "fail",
        severity: "hold",
        owner: "clerk",
        message: `Invoice number ${num} was already used by ${vendor.name} for a different amount (${fmt(reused.total_cents)} then, ${fmt(total)} now).`,
        fields: ["invoice_number"],
        data: { original_invoice_id: reused.id, original_run_id: reused.run_id },
      });
    } else {
      add({
        id: "duplicate",
        stage: "comparing",
        title: "Not a duplicate",
        outcome: "pass",
        message: `No earlier invoice from ${vendor.name} has this number or a look-alike (${plural(earlier.length, "earlier invoice")} checked).`,
        fields: ["invoice_number"],
      });
    }
  }

  if (accessorials.length === 0) {
    add({ id: "accessorials", stage: "comparing", title: "Extra charges are within contract", outcome: "pass", message: "No fuel surcharge, detention or other extra charges on this invoice." });
  } else {
    const over = accessorials.filter((a) => a.billed_cents > a.allowed_cents);
    add({
      id: "accessorials",
      stage: "comparing",
      title: "Extra charges are within contract",
      outcome: over.length ? "fail" : "pass",
      severity: over.length ? "hold" : undefined,
      owner: over.length ? "buyer" : undefined,
      message: accessorials.map((a) => a.explanation).join(" "),
      data: { findings: accessorials, disputed_cents: amounts.accessorial_disputed_cents },
    });
  }

  if (!po || amounts.base_cents === null) {
    add({
      id: "po_amount",
      stage: "comparing",
      title: "Amount fits the purchase order",
      outcome: "skip",
      message: !po ? "Skipped: no purchase order was matched." : "Skipped: the total could not be read.",
    });
  } else {
    const base = amounts.base_cents;
    const remaining = po.amount_cents - po.billed_cents;
    const over = base - remaining;
    const allowed = toleranceFor(po, ctx);
    const earlier = ctx.history.filter((h) => h.po_id === po!.id && h.status === "approved" && h.id !== self?.invoice_id).length;
    const what = amounts.accessorial_cents > 0 || tax > 0 ? "base charges" : "charges";
    const context =
      po.billed_cents > 0
        ? `${po.id} is for ${fmt(po.amount_cents)} and ${fmt(po.billed_cents)} has already been billed${earlier ? ` by ${plural(earlier, "earlier invoice")}` : ""}, leaving ${fmt(remaining)}.`
        : `${po.id} is for ${fmt(po.amount_cents)} and nothing has been billed against it yet.`;
    const data = { po_id: po.id, po_amount: po.amount_cents, billed: po.billed_cents, this_invoice: base, over: Math.max(0, over), allowed };
    if (over > allowed) {
      add({
        id: "po_amount",
        stage: "comparing",
        title: "Amount fits the purchase order",
        outcome: "fail",
        severity: "hold",
        owner: "buyer",
        message: `This invoice bills ${fmt(base)} of ${what}. ${context} Over by ${fmt(over)}; policy allows up to ${fmt(allowed)}.`,
        fields: ["total_cents"],
        data,
      });
    } else if (over > 0) {
      add({
        id: "po_amount",
        stage: "comparing",
        title: "Amount fits the purchase order",
        outcome: "warn",
        message: `This invoice bills ${fmt(base)} of ${what}. ${context} Over by ${fmt(over)}, which is inside the ${fmt(allowed)} tolerance.`,
        fields: ["total_cents"],
        data,
      });
    } else {
      add({
        id: "po_amount",
        stage: "comparing",
        title: "Amount fits the purchase order",
        outcome: "pass",
        message: `This invoice bills ${fmt(base)} of ${what}. ${context}${over === 0 ? " It matches exactly." : ` ${fmt(-over)} will remain.`}`,
        fields: ["total_cents"],
        data,
      });
    }
  }

  if (total !== null && total > ctx.policy.second_approval_over_cents) {
    add({
      id: "second_approval",
      stage: "comparing",
      title: "Within the automatic approval limit",
      outcome: "fail",
      severity: "hold",
      owner: "controller",
      message: `The total of ${fmt(total)} is above the ${fmt(ctx.policy.second_approval_over_cents)} limit for automatic approval, so the controller must sign it off.`,
      fields: ["total_cents"],
    });
  } else if (total !== null) {
    add({
      id: "second_approval",
      stage: "comparing",
      title: "Within the automatic approval limit",
      outcome: "pass",
      message: `${fmt(total)} is under the ${fmt(ctx.policy.second_approval_over_cents)} limit for automatic approval.`,
    });
  }

  return finish(ex, ctx, rules, vendor, po, poMethod, amounts, accessorials);
}

function statusWord(status: string): string {
  return status === "approved" ? "approved for payment" : status === "hold" ? "on hold" : status;
}

function finish(
  ex: Extraction,
  ctx: RuleContext,
  rules: RuleResult[],
  vendor: Vendor | null,
  po: PurchaseOrder | null,
  poMethod: "printed" | "inferred" | null,
  amounts: Amounts,
  accessorials: AccessorialFinding[],
): Evaluation {
  const fails = rules
    .filter((r) => r.outcome === "fail")
    .sort((a, b) => {
      const sev = (r: RuleResult) => (r.severity === "reject" ? 0 : 1);
      return sev(a) - sev(b) || PRIORITY.indexOf(a.id) - PRIORITY.indexOf(b.id);
    });
  const decision = decide(ex, fails, rules, vendor, po, amounts, accessorials);
  return { rules, vendor, po, po_method: poMethod, amounts, decision };
}

const OWNER_NAME: Record<Owner, string> = { clerk: "AP clerk", buyer: "buyer", controller: "controller" };
const REJECT_HEADLINE: Record<string, string> = {
  vendor: "Rejected: vendor is not approved",
  duplicate: "Rejected: duplicate invoice",
};

function decide(
  ex: Extraction,
  fails: RuleResult[],
  rules: RuleResult[],
  vendor: Vendor | null,
  po: PurchaseOrder | null,
  amounts: Amounts,
  accessorials: AccessorialFinding[],
): Decision {
  const who = vendor?.name ?? ex.vendor_name.value ?? "the vendor";
  const inv = ex.invoice_number.value ? `invoice ${ex.invoice_number.value}` : "your invoice";
  const dated = ex.invoice_date.value ? ` dated ${ex.invoice_date.value}` : "";

  if (fails.length === 0) {
    const warnings = rules.filter((r) => r.outcome === "warn").map((r) => r.message);
    return {
      outcome: "approved",
      owner: null,
      rule_id: null,
      headline: amounts.original
        ? `Approved for payment: ${fmtIn(amounts.original.total_cents, amounts.original.currency)} (${fmt(amounts.total_cents)}) to ${who}`
        : `Approved for payment: ${fmt(amounts.total_cents)} to ${who}`,
      reason: `Every check passed${po ? ` against ${po.id}` : ""}.`,
      also: warnings,
      next_step: "Nothing for you to do. It goes into the next payment run.",
      suggested_payment_cents: amounts.total_cents,
      draft_message: null,
    };
  }

  const main = fails[0];
  const also = fails.slice(1).map((f) => f.message);
  const rejected = main.severity === "reject";
  const owner = rejected ? null : (main.owner ?? "clerk");
  let next = "";
  let suggested: number | null = null;
  let draft: Decision["draft_message"] = null;

  switch (main.id) {
    case "document_type":
      next = "File it as correspondence. No payment is due on this document.";
      break;
    case "currency":
      next = "Check which currency the vendor should be billing in. If it is right, ask finance to add the rate or update the vendor record.";
      break;
    case "required_fields": {
      const need = [...((main.data?.missing as string[]) ?? []), ...((main.data?.unsure as string[]) ?? [])];
      next = `Read the ${need.join(" and ")} from the document and enter ${need.length === 1 ? "it" : "them"}, or ask the vendor for a clean copy.`;
      draft = {
        to: who,
        subject: `Please resend ${inv}${dated}`,
        body: `Hello,\n\nWe received ${inv}${dated}, but we could not read the following from the copy sent: ${need.join(", ")}.\n\nPlease send a clear copy showing ${need.length === 1 ? "this" : "these"} so we can process it for payment.\n\nThank you,\nAccounts Payable, Northline Freight`,
      };
      break;
    }
    case "arithmetic":
      next = "Ask the vendor for a corrected invoice. Do not pay either figure until they confirm which is right.";
      draft = {
        to: who,
        subject: `Query on ${inv}: totals do not add up`,
        body: `Hello,\n\nOn ${inv}${dated}: ${main.message}\n\nPlease confirm the correct amount and send a corrected invoice.\n\nThank you,\nAccounts Payable, Northline Freight`,
      };
      break;
    case "invoice_date":
      next = "Check the date with the vendor before processing.";
      break;
    case "vendor":
      next = rejected
        ? "Do not pay. If this is a real supplier, it must go through vendor onboarding first."
        : "Check the vendor name on the document and correct it below.";
      if (!rejected) break;
      draft = {
        to: who,
        subject: `Unable to process ${inv}`,
        body: `Hello,\n\nWe cannot process ${inv}${dated} because your company is not set up as an approved vendor with Northline Freight.\n\nPlease contact the person who ordered this work so they can start vendor onboarding.\n\nAccounts Payable, Northline Freight`,
      };
      break;
    case "bank_details":
      next = "Pay nothing to this vendor yet. Call them on the phone number already on file (never one from this invoice) and confirm whether their bank details really changed. Then update the vendor record and approve, or reject.";
      break;
    case "po_match":
      next = "Choose the right purchase order, or ask the vendor which order this invoice is for.";
      draft = {
        to: who,
        subject: `Which purchase order is ${inv} for?`,
        body: `Hello,\n\nWe could not match ${inv}${dated} for ${fmt(amounts.total_cents)} to a purchase order.\n\nPlease reply with the Northline purchase order number this invoice relates to.\n\nThank you,\nAccounts Payable, Northline Freight`,
      };
      break;
    case "duplicate":
      next = rejected
        ? "Do not pay. This invoice is already on file."
        : "Compare the two invoices side by side. If they are the same, reject this one.";
      draft = {
        to: who,
        subject: `${inv} appears to be a duplicate`,
        body: `Hello,\n\n${main.message}\n\nIf this is a separate charge, please tell us what it covers. Otherwise no action is needed and it will not be paid twice.\n\nAccounts Payable, Northline Freight`,
      };
      break;
    case "accessorials": {
      suggested = amounts.total_cents === null ? null : amounts.total_cents - amounts.accessorial_disputed_cents;
      const over = accessorials.filter((a) => a.billed_cents > a.allowed_cents);
      next = `Suggested: pay ${fmt(suggested)} now (everything the contract allows) and dispute the remaining ${fmt(amounts.accessorial_disputed_cents)} with the carrier.`;
      draft = {
        to: who,
        subject: `Dispute on ${inv}: ${over.map((o) => o.label.toLowerCase()).join(", ")}`,
        body: `Hello,\n\nOn ${inv}${dated}:\n\n${over.map((o) => `- ${o.explanation}`).join("\n")}\n\nWe will pay ${fmt(suggested)} and are disputing ${fmt(amounts.accessorial_disputed_cents)}. Please send a credit note, or the signed delivery record supporting the charge.\n\nThank you,\nAccounts Payable, Northline Freight`,
      };
      break;
    }
    case "po_amount": {
      const d = main.data as { over: number; po_id: string };
      next = `The buyer for ${d.po_id} decides: raise the purchase order by ${fmt(d.over)} if the extra work was ordered, or reject the excess.`;
      draft = {
        to: `Buyer for ${d.po_id}`,
        subject: `${who}: ${inv} is ${fmt(d.over)} over ${d.po_id}`,
        body: `${main.message}\n\nPlease either increase ${d.po_id} by ${fmt(d.over)} or tell AP to reject the excess.`,
      };
      break;
    }
    case "second_approval":
      next = "The controller reviews and approves or rejects.";
      break;
    default:
      next = "Review and decide.";
  }

  return {
    outcome: rejected ? "rejected" : "hold",
    owner,
    rule_id: main.id,
    headline: rejected
      ? (REJECT_HEADLINE[main.id] ?? "Rejected")
      : main.id === "bank_details"
        ? "Payment blocked: bank details do not match the vendor record"
        : `On hold for the ${OWNER_NAME[owner!]}`,
    reason: main.message,
    also,
    next_step: next,
    suggested_payment_cents: suggested,
    draft_message: draft,
  };
}
