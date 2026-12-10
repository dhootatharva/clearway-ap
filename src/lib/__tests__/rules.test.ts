import { describe, expect, it } from "vitest";
import { perfectExtraction, samples, seedContext } from "../fixtures";
import { evaluate } from "../rules";
import { normaliseInvoiceNumber } from "../money";

describe("every sample invoice reaches its expected decision", () => {
  for (const spec of samples) {
    it(`${spec.key}: ${spec.expect.outcome}`, () => {
      const result = evaluate(perfectExtraction(spec), seedContext());
      const e = spec.expect as { outcome: string; owner?: string; rule?: string };
      expect(result.decision.outcome).toBe(e.outcome);
      if (e.owner) expect(result.decision.owner).toBe(e.owner);
      if (e.rule) expect(result.decision.rule_id).toBe(e.rule);
    });
  }
});

describe("the numbers in the explanations", () => {
  const run = (key: string) => evaluate(perfectExtraction(samples.find((s) => s.key === key)!), seedContext());

  it("detention: allows 3 hrs at $60 and suggests a short-pay", () => {
    const r = run("accessorial");
    expect(r.amounts.accessorial_disputed_cents).toBe(29500);
    expect(r.decision.suggested_payment_cents).toBe(719500);
    expect(r.decision.reason).toContain("$180.00");
  });

  it("split PO: over by exactly one load", () => {
    const rule = run("split-po").rules.find((x) => x.id === "po_amount")!;
    expect(rule.data).toMatchObject({ billed: 1380000, this_invoice: 920000, over: 460000, allowed: 5000 });
  });

  it("implied PO: matched by reference, flagged as inferred", () => {
    const r = run("implied-po");
    expect(r.po?.id).toBe("PO-7740");
    expect(r.po_method).toBe("inferred");
    expect(r.rules.find((x) => x.id === "po_match")!.outcome).toBe("warn");
  });

  it("scan: names the fields a person must read and guesses nothing", () => {
    const rule = run("scan-gaps").rules.find((x) => x.id === "required_fields")!;
    expect(rule.data).toMatchObject({ missing: ["invoice number", "total"] });
  });
});

describe("policy changes change decisions", () => {
  it("an overage inside tolerance passes, outside it holds", () => {
    const spec = samples.find((s) => s.key === "happy-path")!;
    const ex = perfectExtraction(spec);
    ex.lines[0].amount_cents = 429000; // $40 over the $4,250 PO
    ex.lines[0].unit_price_cents = 429000;
    ex.lines[1].amount_cents = 59500;
    ex.lines[1].unit_price_cents = 59500;
    ex.subtotal_cents.value = 488500;
    ex.total_cents.value = 488500;
    expect(evaluate(ex, seedContext()).decision.outcome).toBe("approved");
    const strict = seedContext();
    strict.policy.tolerance_abs_cents = 2000;
    expect(evaluate(ex, strict).decision.outcome).toBe("hold");
  });

  it("a low-confidence total is never auto-approved", () => {
    const ex = perfectExtraction(samples.find((s) => s.key === "happy-path")!);
    ex.total_cents.confidence = "low";
    expect(evaluate(ex, seedContext()).decision.outcome).toBe("hold");
  });

  it("the same invoice twice is rejected as an exact duplicate", () => {
    const spec = samples.find((s) => s.key === "happy-path")!;
    const ctx = seedContext();
    ctx.history.push({ id: "x", run_id: null, vendor_id: "V001", invoice_number: "INV-RC-20931", invoice_date: "2026-12-03", total_cents: 484500, po_id: "PO-7702", status: "approved" });
    const r = evaluate(perfectExtraction(spec), ctx);
    expect(r.decision.outcome).toBe("rejected");
    expect(r.decision.rule_id).toBe("duplicate");
  });
});

describe("invoice number normalising", () => {
  it("treats INV-0042 and 42 as the same", () => {
    expect(normaliseInvoiceNumber("INV-0042")).toBe(normaliseInvoiceNumber("42"));
    expect(normaliseInvoiceNumber("BMT-5540")).not.toBe(normaliseInvoiceNumber("BMT-5510"));
  });
});

describe("protections added after the audit", () => {
  const read = (key: string) => perfectExtraction(samples.find((s) => s.key === key)!);

  it("a detention line mislabelled as a service is still checked against the contract", () => {
    const ex = read("accessorial");
    for (const l of ex.lines) if (l.category === "detention") l.category = "service";
    const r = evaluate(ex, seedContext());
    expect(r.decision.rule_id).toBe("accessorials");
    expect(r.amounts.accessorial_disputed_cents).toBe(29500);
  });

  it("a line where quantity times rate is not the amount billed is held", () => {
    const ex = read("happy-path");
    ex.lines[0].quantity = 2;
    const r = evaluate(ex, seedContext());
    expect(r.decision.outcome).toBe("hold");
    expect(r.decision.rule_id).toBe("arithmetic");
  });

  it("a rate printed to a fraction of a cent is not mistaken for a maths error", () => {
    const ex = read("happy-path");
    ex.lines = [{ description: "Diesel", category: "other", quantity: 2500, unit_price_cents: 336.5, amount_cents: 841250, source_text: null }];
    ex.subtotal_cents.value = 841250;
    ex.total_cents.value = 841250;
    const r = evaluate(ex, seedContext());
    expect(r.rules.find((x) => x.id === "arithmetic")!.outcome).toBe("pass");
  });

  it("an add-on label on an invoice with no freight move is treated as an ordinary charge", () => {
    const ex = read("bundled");
    ex.lines[0].category = "other_accessorial";
    expect(evaluate(ex, seedContext()).decision.outcome).toBe("approved");
  });

  it("a reference filed under other details still finds the purchase order", () => {
    const ex = read("implied-po");
    ex.other_fields = ex.references;
    ex.references = [];
    const r = evaluate(ex, seedContext());
    expect(r.po?.id).toBe("PO-7740");
    expect(r.decision.outcome).toBe("approved");
  });

  it("a US vendor billing in another currency is held, not compared as dollars", () => {
    const ex = read("happy-path");
    ex.currency = "CAD";
    const r = evaluate(ex, seedContext());
    expect(r.decision.outcome).toBe("hold");
    expect(r.decision.rule_id).toBe("currency");
  });

  it("a Canadian vendor's invoice is converted, checked in dollars and flagged", () => {
    const r = evaluate(read("foreign-currency"), seedContext());
    expect(r.decision.outcome).toBe("approved");
    expect(r.amounts.total_cents).toBe(483840);
    expect(r.amounts.base_cents).toBe(432000);
    expect(r.amounts.original).toMatchObject({ currency: "CAD", total_cents: 672000 });
    expect(r.decision.headline).toContain("CAD 6,720.00 ($4,838.40)");
    expect(r.decision.also.join(" ")).toContain("Converted at 1 CAD = 0.72 USD");
  });

  it("a bare dollar sign on a Canadian vendor's invoice means Canadian dollars", () => {
    const ex = read("foreign-currency");
    ex.currency = null;
    const r = evaluate(ex, seedContext());
    expect(r.amounts.total_cents).toBe(483840);
    expect(r.decision.outcome).toBe("approved");
  });

  it("the exchange rate used is the one in force on the invoice date", () => {
    const ex = read("foreign-currency");
    ex.invoice_date.value = "2026-11-20";
    expect(evaluate(ex, seedContext()).amounts.original).toMatchObject({ usd_per_unit: 0.715, as_of: "2026-11-01" });
    ex.invoice_date.value = "2026-12-04";
    expect(evaluate(ex, seedContext()).amounts.original).toMatchObject({ usd_per_unit: 0.72, as_of: "2026-12-01" });
  });

  it("a currency with no rate on file is held", () => {
    const ex = read("foreign-currency");
    ex.currency = "CAD";
    const ctx = seedContext();
    ctx.fx = {};
    expect(evaluate(ex, ctx).decision.rule_id).toBe("currency");
  });

  it("changed bank details block payment and go to the controller, not the bin", () => {
    const r = evaluate(read("bank-change"), seedContext());
    expect(r.decision.outcome).toBe("hold");
    expect(r.decision.owner).toBe("controller");
    expect(r.decision.rule_id).toBe("bank_details");
  });

  it("a low-confidence PO number or date is not trusted", () => {
    for (const key of ["po_number", "invoice_date", "vendor_name"] as const) {
      const ex = read("happy-path");
      ex[key].confidence = "low";
      expect(evaluate(ex, seedContext()).decision.outcome).toBe("hold");
    }
  });

  it("an unknown vendor read without full confidence is held for a person, not rejected", () => {
    const ex = read("unapproved-vendor");
    ex.vendor_name.confidence = "medium";
    const r = evaluate(ex, seedContext());
    expect(r.decision.outcome).toBe("hold");
    expect(r.decision.owner).toBe("clerk");
  });
});
