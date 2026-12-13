// Cases found by the end-to-end audit: each was a way for an invoice that
// should be stopped to be approved. Each starts from the clean sample, which
// is approved, and changes one thing.
import { describe, expect, it } from "vitest";
import { perfectExtraction, samples, seedContext } from "../fixtures";
import { verifyAgainstText } from "../reader";
import { evaluate } from "../rules";
import type { Extraction } from "../types";

const clean = (): Extraction => perfectExtraction(samples.find((s) => s.key === "happy-path")!);
const decide = (change: (ex: Extraction) => void) => {
  const ex = clean();
  change(ex);
  return evaluate(ex, seedContext()).decision;
};
const retotal = (ex: Extraction) => {
  const sum = ex.lines.reduce((a, l) => a + (l.amount_cents ?? 0), 0);
  ex.subtotal_cents.value = sum;
  ex.total_cents.value = sum + (ex.tax_cents.value ?? 0);
};

describe("audit: ways a bad invoice used to get approved", () => {
  it("the clean sample is approved to begin with", () => {
    expect(decide(() => {}).outcome).toBe("approved");
  });

  it("a fuel surcharge split over several lines gets one allowance, not one each", () => {
    const d = decide((ex) => {
      const fuel = ex.lines.find((l) => l.category === "fuel_surcharge")!;
      for (let i = 0; i < 4; i++) ex.lines.push({ ...fuel });
      retotal(ex);
    });
    expect(d.outcome).toBe("hold");
    expect(d.rule_id).toBe("accessorials");
  });

  it("several lumper fees share the one contract limit", () => {
    const d = decide((ex) => {
      const fuel = ex.lines.find((l) => l.category === "fuel_surcharge")!;
      for (let i = 0; i < 3; i++) ex.lines.push({ ...fuel, category: "lumper", description: "Lumper fee", amount_cents: 25000, quantity: 1, unit_price_cents: 25000 });
      retotal(ex);
    });
    expect(d.outcome).toBe("hold");
    expect(d.rule_id).toBe("accessorials");
  });

  it("an amount far above any tax rate cannot ride through as tax", () => {
    const d = decide((ex) => {
      ex.tax_cents.value = 1_500_000;
      ex.tax_included_in_lines = false;
      retotal(ex);
    });
    expect(d.outcome).toBe("hold");
    expect(d.rule_id).toBe("arithmetic");
  });

  it("ordinary sales tax is still fine", () => {
    const d = decide((ex) => {
      ex.tax_cents.value = Math.round(ex.lines.reduce((a, l) => a + (l.amount_cents ?? 0), 0) * 0.0825);
      ex.tax_included_in_lines = false;
      retotal(ex);
    });
    expect(d.rule_id).not.toBe("arithmetic");
  });

  it.each(["01/15/2025", "12/31/2027", "15.01.2025", "2026-13-45"])("a date read as %s is sent to a person", (date) => {
    const d = decide((ex) => {
      ex.invoice_date.value = date;
    });
    expect(d.outcome).toBe("hold");
    expect(d.rule_id).toBe("invoice_date");
  });

  it.each([-5_000_000, 0])("a total of %i cents is never approved", (total) => {
    const d = decide((ex) => {
      ex.total_cents.value = total;
    });
    expect(d.outcome).not.toBe("approved");
  });

  it("a scan whose two readings disagree on the bank account goes to the controller", () => {
    const d = decide((ex) => {
      ex.bank_account_last4.agreed = false;
    });
    expect(d.outcome).toBe("hold");
    expect(d.owner).toBe("controller");
  });

  it.each(["Carriers", "Ridge", "Atlas"])("the bare word %s is not accepted as an approved vendor", (name) => {
    const d = decide((ex) => {
      ex.vendor_name.value = name;
    });
    expect(d.outcome).not.toBe("approved");
  });

  it("a number that merely shares digits with a PO reference does not match that PO", () => {
    const ex = clean();
    ex.po_number.value = null;
    ex.references = [{ label: "Miles", value: "842", source_text: "Miles: 842" }];
    ex.other_fields = [];
    const r = evaluate(ex, seedContext());
    expect(r.rules.find((x) => x.id === "po_match")?.data).not.toMatchObject({ method: "inferred", reference: true });
    expect(r.po_method === "inferred" && r.rules.find((x) => x.id === "po_match")!.message.includes("884213")).toBe(false);
  });
});

describe("audit: the independent check on the reading", () => {
  const text = "Ridgeline Carriers LLC  Invoice INV-RC-20931  PO-7702  Subtotal $14,845.00  TOTAL DUE $14,845.00";

  it("does not accept the model's own quote as proof of a wrong total", () => {
    const ex = clean();
    ex.total_cents.value = 484500;
    ex.total_cents.source_text = "TOTAL DUE";
    verifyAgainstText(ex, text);
    expect(ex.total_cents.verified).toBe(false);
    expect(ex.total_cents.confidence).toBe("low");
  });

  it("finds the right total however it is printed", () => {
    for (const printed of ["$4,845.00", "4845.00", "USD 4,845", "4845"]) {
      const ex = clean();
      verifyAgainstText(ex, `Ridgeline Carriers LLC INV-RC-20931 PO-7702 Total ${printed} thank you`);
      expect(ex.total_cents.verified, printed).toBe(true);
    }
  });
});
