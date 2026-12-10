import Link from "next/link";
import { ago } from "@/lib/format";
import { fmt } from "@/lib/money";
import type { InvoiceRow } from "@/lib/queries";
import { StatusBadge } from "./StatusBadge";

export function invoiceHref(i: InvoiceRow): string {
  return i.latest_run_id ? `/runs/${i.latest_run_id}` : `/invoices/${i.id}`;
}

export function InvoiceTable({ rows, empty }: { rows: InvoiceRow[]; empty: string }) {
  if (rows.length === 0) return <p className="rounded-lg border border-line bg-white p-6 text-sm text-muted">{empty}</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-white">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <th className="px-4 py-2.5 font-medium">Vendor</th>
            <th className="px-4 py-2.5 font-medium">Invoice</th>
            <th className="px-4 py-2.5 font-medium">PO</th>
            <th className="px-4 py-2.5 text-right font-medium">Amount</th>
            <th className="px-4 py-2.5 font-medium">Status</th>
            <th className="px-4 py-2.5 font-medium">Why</th>
            <th className="px-4 py-2.5 font-medium">Received</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i.id} className="border-b border-line last:border-0 hover:bg-wash">
              <td className="px-4 py-2.5">
                <Link href={invoiceHref(i)} className="font-medium text-brand hover:underline">
                  {i.vendor_name ?? i.file_name ?? "Unread document"}
                </Link>
                {i.source === "seed" && <span className="ml-2 rounded bg-wash px-1.5 py-0.5 text-[11px] text-muted">sample history</span>}
              </td>
              <td className="px-4 py-2.5 font-mono text-xs">{i.invoice_number ?? "—"}</td>
              <td className="px-4 py-2.5 font-mono text-xs">{i.po_id ?? "—"}</td>
              <td className="px-4 py-2.5 text-right tabular-nums">{i.total_cents === null ? "—" : fmt(i.total_cents)}</td>
              <td className="px-4 py-2.5">
                <StatusBadge status={i.status} owner={i.resolution ? null : i.owner} />
              </td>
              <td className="max-w-md px-4 py-2.5 text-muted">
                <span className="line-clamp-2">{i.resolution ?? i.reason ?? ""}</span>
              </td>
              <td className="px-4 py-2.5 whitespace-nowrap text-muted">{ago(i.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
