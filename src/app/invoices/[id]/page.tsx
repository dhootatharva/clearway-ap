import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { StatusBadge } from "@/components/StatusBadge";
import { clock } from "@/lib/format";
import { fmt } from "@/lib/money";
import { getSeedInvoice } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const found = await getSeedInvoice(id);
  if (!found) notFound();
  const i = found.invoice;
  if (i.latest_run_id) redirect(`/runs/${i.latest_run_id}`);
  const rows: [string, string][] = [
    ["Invoice number", i.invoice_number ?? "—"],
    ["Invoice date", i.invoice_date ?? "—"],
    ["Purchase order", i.po_id ?? "None matched"],
    ["Amount", fmt(i.total_cents)],
    ["Recorded", clock(i.created_at)],
  ];
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/dashboard" className="text-sm font-medium text-brand hover:underline">← Back to dashboard</Link>
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{i.vendor_name}</h1>
        <StatusBadge status={i.status} owner={i.resolution ? null : i.owner} />
      </div>
      <p className="rounded-lg border border-line bg-info-wash p-3 text-sm">
        This is a sample history record, loaded so the dashboard and the duplicate and PO-balance checks have a past to work with. It was not processed live, so there is no document or step-by-step trail for it.
      </p>
      <dl className="divide-y divide-line rounded-lg border border-line bg-white text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between px-4 py-2.5">
            <dt className="text-muted">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {i.reason && <p className="rounded-lg border border-line bg-white p-4 text-sm"><span className="font-semibold">Reason: </span>{i.reason}</p>}
      {i.resolution && <p className="rounded-lg border border-line bg-white p-4 text-sm"><span className="font-semibold">Outcome: </span>{i.resolution}</p>}
    </div>
  );
}
