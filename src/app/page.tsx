import { InvoiceTable } from "@/components/InvoiceTable";
import { StartRun, type SampleCard } from "@/components/StartRun";
import { samples } from "@/lib/fixtures";
import { listInvoices } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function Inbox() {
  const recent = (await listInvoices(60)).filter((i) => i.source !== "seed").slice(0, 8);
  const cards: SampleCard[] = [...samples]
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ key: s.key, title: s.title, blurb: s.blurb, demo: s.demo, kind: s.scan ? "Scanned PDF" : "Digital PDF" }));
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Invoice inbox</h1>
        <p className="mt-1 max-w-3xl text-muted">
          Each invoice is read by AI, then checked against the purchase order, the contract and past invoices by fixed rules. You get a decision, the reason for it, and what to do next.
        </p>
      </div>
      <StartRun samples={cards} />
      <section>
        <h2 className="mb-3 text-base font-semibold">Recently processed</h2>
        <InvoiceTable rows={recent} empty="Nothing processed yet. Drop a PDF above or try a sample invoice." />
      </section>
    </div>
  );
}
