import { describe, expect, it } from "vitest";
import { perfectExtraction, samples } from "../fixtures";
import { reconcile, toExtraction } from "../reader";

describe("reader output handling", () => {
  it("converts dollars to exact cents and blanks to null", () => {
    const f = <T,>(value: T) => ({ value, confidence: "high" as const, source_text: String(value), page: 1 });
    const ex = toExtraction({
      document_type: "invoice",
      vendor_name: f("Ridgeline Carriers LLC"),
      invoice_number: f("  "),
      invoice_date: f("2026-12-03"),
      po_number: f(null),
      references: [],
      lines: [{ description: "Diesel", category: "other", quantity: 2500, unit_price: 3.285, amount: 8212.5, source_text: null }],
      subtotal: f(8412.5),
      tax: f(null),
      total: f(4845.1),
      tax_included_in_lines: false,
      bank_account_last4: f("4417"),
      currency: "usd",
      payment_terms: "Net 30",
      due_date: null,
      other_fields: [{ label: "Ship date", value: "2026-12-01", source_text: "Ship date: 12/01/2026" }],
      notes: null,
    });
    expect(ex.currency).toBe("USD");
    expect(ex.total_cents.value).toBe(484510);
    expect(ex.lines[0].amount_cents).toBe(821250);
    expect(ex.invoice_number.value).toBeNull();
    expect(ex.invoice_number.confidence).toBe("low");
  });

  it("two readings of a scan that agree are marked as agreed", () => {
    const spec = samples.find((x) => x.key === "happy-path")!;
    const a = perfectExtraction(spec);
    const r = reconcile(a, perfectExtraction(spec));
    expect(r.disagreed).toEqual([]);
    expect(a.total_cents.agreed).toBe(true);
    expect(a.total_cents.confidence).toBe("high");
  });

  it("two readings that differ on the total make it low confidence", () => {
    const spec = samples.find((x) => x.key === "happy-path")!;
    const a = perfectExtraction(spec);
    const b = perfectExtraction(spec);
    b.total_cents.value = 484600;
    b.invoice_number.value = "inv-rc 20931"; // formatting only: not a disagreement
    const r = reconcile(a, b);
    expect(r.disagreed).toEqual(["total"]);
    expect(a.total_cents.confidence).toBe("low");
    expect(a.invoice_number.agreed).toBe(true);
  });
});
