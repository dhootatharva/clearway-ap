import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.CLEARWAY_DATA_DIR = mkdtempSync(path.join(tmpdir(), "clearway-test-"));
delete process.env.DATABASE_URL;

// The model call is replaced by the known-correct reading of each sample, so
// these tests cover everything around it: storage, stages, events, PO balance.
vi.mock("../reader", async (original) => {
  const actual = await original<typeof import("../reader")>();
  const { perfectExtraction, samples } = await import("../fixtures");
  return {
    ...actual,
    readChecked: vi.fn(async (pdf: Buffer, pdfText: string) => {
      const key = (globalThis as { __sampleKey?: string }).__sampleKey;
      if (key === "__fail__") throw new actual.ReaderError("No model credentials are set up on this server, so the document could not be read.", "no_credentials");
      void pdf;
      const read = { extraction: perfectExtraction(samples.find((s) => s.key === key)!), model: "test", input_tokens: 5000, output_tokens: 900, cost_usd: 0.038, ms: 12 };
      const isScan = pdfText.replace(/\s/g, "").length < 40;
      return { read, isScan, textCheck: isScan ? null : actual.verifyAgainstText(read.extraction, pdfText), twice: isScan ? { compared: 5, disagreed: [] } : null };
    }),
  };
});

import { getDb } from "../db";
import { samples } from "../fixtures";
import { applyAction, applyCorrection, createRun, executeRun } from "../pipeline";
import { getMetrics, getRunView } from "../queries";

async function runSample(key: string, readerKey = key) {
  const spec = samples.find((s) => s.key === key)!;
  const bytes = readFileSync(path.join(process.cwd(), "samples", spec.file));
  (globalThis as { __sampleKey?: string }).__sampleKey = readerKey;
  const { runId } = await createRun({ bytes, name: spec.file, source: "sample", sampleKey: key });
  await executeRun(runId);
  return (await getRunView(runId))!;
}

const poBilled = async (id: string) => (await (await getDb()).query<{ billed_cents: number }>("SELECT billed_cents FROM purchase_orders WHERE id = $1", [id]))[0].billed_cents;

describe("pipeline against a real database", () => {
  beforeAll(async () => {
    await getDb();
  }, 60_000);

  it("seeds history so the dashboard is not empty", async () => {
    const m = await getMetrics();
    expect(m.total).toBe(14);
    expect(m.held_open).toBe(2);
  });

  it("happy path: six stages, approved, PO balance updated once", async () => {
    const v = await runSample("happy-path");
    expect(v.invoice.status).toBe("approved");
    expect(v.events.filter((e) => e.status !== "started").map((e) => e.stage)).toEqual(["received", "reading", "checking", "matching", "comparing", "deciding"]);
    expect(v.events.find((e) => e.stage === "received" && e.status === "done")!.summary).toContain("digital PDF");
    expect(await poBilled("PO-7702")).toBe(425000);
    await executeRun(v.run.id); // running it again must change nothing
    expect(await poBilled("PO-7702")).toBe(425000);
  });

  it("the same invoice submitted again is rejected as a duplicate", async () => {
    const v = await runSample("happy-path");
    expect(v.invoice.status).toBe("rejected");
    expect(v.invoice.rule_id).toBe("duplicate");
    expect(v.events[1].summary).toContain("submitted before");
    expect(await poBilled("PO-7702")).toBe(425000);
  });

  it("scan is detected as a scan and held for the clerk", async () => {
    const v = await runSample("scan-gaps");
    expect(v.run.is_scan).toBe(true);
    expect(v.invoice.status).toBe("hold");
    expect(v.invoice.owner).toBe("clerk");
  });

  it("split PO holds and leaves the PO balance alone", async () => {
    const v = await runSample("split-po");
    expect(v.invoice.status).toBe("hold");
    expect(v.invoice.owner).toBe("buyer");
    expect(await poBilled("PO-7731")).toBe(1380000);
  });

  it("near-duplicate and detention cases hold for the right owner", async () => {
    expect((await runSample("near-duplicate")).invoice.rule_id).toBe("duplicate");
    const d = await runSample("accessorial");
    expect(d.invoice.owner).toBe("buyer");
    expect(d.run.evaluation!.decision.suggested_payment_cents).toBe(719500);
  });

  it("a buyer approving a hold updates the PO and is logged", async () => {
    const v = await runSample("hidden-instruction");
    expect(v.invoice.status).toBe("hold");
    await applyAction(v.invoice.id, { actor: "buyer", action: "approve", note: "Extra stop was requested by us." });
    const after = (await getRunView(v.run.id))!;
    expect(after.invoice.status).toBe("approved");
    expect(after.invoice.resolution).toContain("Approved by Buyer");
    expect(after.audit.at(-1)!.action).toContain("Approved");
    expect(await poBilled("PO-7750")).toBe(470000);
  });

  it("a text PDF whose reading does not match its own text is not auto-approved", async () => {
    // File is the implied-PO invoice, but the reader returns the bundled invoice's fields.
    const v = await runSample("implied-po", "bundled");
    expect(v.invoice.status).not.toBe("approved");
    expect(v.events.find((e) => e.stage === "reading" && e.status === "done")!.summary).toContain("could not find");
  });

  it("when the model cannot be reached the run ends cleanly with a person as owner", async () => {
    const v = await runSample("bundled", "__fail__");
    expect(v.run.status).toBe("failed");
    expect(v.invoice.status).toBe("hold");
    expect(v.invoice.owner).toBe("clerk");
    expect(v.events.at(-1)!.status).toBe("failed");
  });

  it("a person fills in what the scan was missing and the rules decide again", async () => {
    const v = await runSample("scan-gaps");
    expect(v.invoice.rule_id).toBe("required_fields");
    await applyCorrection(v.invoice.id, { actor: "clerk", fields: { invoice_number: "IFM-88213", total: "1,284.50" }, note: "Read from the paper original." });
    const after = (await getRunView(v.run.id))!;
    expect(after.run.extraction!.invoice_number.corrected).toBe(true);
    expect(after.run.extraction!.total_cents.value).toBe(128450);
    // The missing details are no longer the reason; whatever the rules now say stands.
    expect(after.invoice.rule_id).not.toBe("required_fields");
    expect(after.audit.some((a) => a.action === "Corrected the reading")).toBe(true);
    expect(after.events.at(-1)!.stage).toBe("deciding");
  });
});
