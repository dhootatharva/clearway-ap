import Link from "next/link";
import { invoiceHref, InvoiceTable } from "@/components/InvoiceTable";
import { ResetDemo } from "@/components/ResetDemo";
import { ago, OWNER_LABEL } from "@/lib/format";
import { fmt } from "@/lib/money";
import { getMetrics, listInvoices } from "@/lib/queries";
import { getRole } from "@/lib/role";

export const dynamic = "force-dynamic";

const FILTERS = [
  ["all", "All"],
  ["approved", "Approved"],
  ["hold", "On hold"],
  ["rejected", "Rejected"],
] as const;

const RULE_LABEL: Record<string, string> = {
  po_amount: "Over the purchase order",
  accessorials: "Extra charges above contract",
  duplicate: "Duplicate or look-alike",
  required_fields: "Missing or unclear details",
  po_match: "No clear purchase order",
  arithmetic: "Totals do not add up",
  vendor: "Vendor not approved",
  bank_details: "Bank details changed",
  document_type: "Not an invoice",
  invoice_date: "Date problem",
  second_approval: "Above approval limit",
  unreadable: "Could not be read",
};

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </div>
  );
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ status?: string; queue?: string }> }) {
  const [{ status = "all", queue = "mine" }, role, all, m] = await Promise.all([searchParams, getRole(), listInvoices(300), getMetrics()]);
  const openHolds = all.filter((i) => i.status === "hold" && !i.resolution);
  const mine = queue === "all" || role === "controller" ? openHolds : openHolds.filter((i) => i.owner === role);
  const rows = status === "all" ? all : all.filter((i) => i.status === status);
  const touchless = m.total ? Math.round((m.approved_auto / m.total) * 100) : 0;
  const byReason = new Map<string, { n: number; cents: number }>();
  for (const i of all.filter((x) => x.status === "hold" || x.status === "rejected")) {
    const key = RULE_LABEL[i.rule_id ?? ""] ?? "Other";
    const cur = byReason.get(key) ?? { n: 0, cents: 0 };
    byReason.set(key, { n: cur.n + 1, cents: cur.cents + (i.total_cents ?? 0) });
  }
  const reasons = [...byReason.entries()].sort((a, b) => b[1].n - a[1].n);
  const maxN = Math.max(1, ...reasons.map((r) => r[1].n));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-muted">Every invoice, what was decided and why. Includes {m.total - m.live_runs} sample history records and {m.live_runs} processed live.</p>
        </div>
        <ResetDemo />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile label="Invoices decided" value={String(m.total)} />
        <Tile label="Approved with no human" value={`${touchless}%`} sub={`${m.approved_auto} of ${m.total}`} />
        <Tile label="Waiting on a person" value={String(m.held_open)} sub={`${m.rejected} rejected`} />
        <Tile label="Held back or rejected" value={fmt(m.value_held_cents)} sub={`${fmt(m.value_approved_cents)} approved`} />
        <Tile
          label="Per invoice"
          value={m.avg_seconds === null ? "—" : `${m.avg_seconds.toFixed(1)} s`}
          sub={m.avg_cost_usd === null ? "Model cost appears after the first live run" : `Model cost $${m.avg_cost_usd.toFixed(3)} (live runs)`}
        />
      </div>

      <section>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">
            Needs attention{role === "controller" || queue === "all" ? "" : ` from you, the ${OWNER_LABEL[role].replace("Buyer", "buyer")}`} <span className="font-normal text-muted">({mine.length})</span>
          </h2>
          {role !== "controller" && (
            <Link href={`/dashboard?queue=${queue === "all" ? "mine" : "all"}`} className="text-sm font-medium text-brand hover:underline">
              {queue === "all" ? "Show only mine" : `Show everyone's (${openHolds.length})`}
            </Link>
          )}
        </div>
        {mine.length === 0 ? (
          <p className="rounded-lg border border-line bg-white p-6 text-sm text-muted">Nothing is waiting on you. Switch role at the top right to see another person&apos;s queue.</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {mine.map((i) => (
              <li key={i.id}>
                <Link href={invoiceHref(i)} className="block rounded-lg border border-line border-l-4 border-l-warn bg-white p-4 hover:shadow-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="font-semibold">{i.vendor_name ?? i.file_name}</p>
                    <p className="tabular-nums">{i.total_cents === null ? "" : fmt(i.total_cents)}</p>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {RULE_LABEL[i.rule_id ?? ""] ?? "Needs review"} · for the {OWNER_LABEL[i.owner ?? "clerk"].replace("Buyer", "buyer").replace("Controller", "controller")} · {ago(i.created_at)}
                  </p>
                  <p className="mt-2 line-clamp-2 text-sm text-muted">{i.reason}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-base font-semibold">Why invoices are stopped</h2>
        <div className="rounded-lg border border-line bg-white p-4">
          <table className="w-full text-sm">
            <caption className="sr-only">Held and rejected invoices by reason</caption>
            <tbody>
              {reasons.map(([label, v]) => (
                <tr key={label}>
                  <th scope="row" className="w-64 py-1.5 pr-4 text-left font-normal">{label}</th>
                  <td className="py-1.5">
                    <div className="h-4 rounded-sm bg-brand" style={{ width: `${(v.n / maxN) * 100}%`, minWidth: 4 }} />
                  </td>
                  <td className="w-16 py-1.5 pl-3 text-right tabular-nums">{v.n}</td>
                  <td className="w-32 py-1.5 pl-3 text-right tabular-nums text-muted">{fmt(v.cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">All invoices</h2>
          <div className="flex gap-1" role="group" aria-label="Filter by status">
            {FILTERS.map(([value, label]) => (
              <Link
                key={value}
                href={value === "all" ? "/dashboard" : `/dashboard?status=${value}`}
                aria-current={status === value ? "true" : undefined}
                className={`rounded-md px-3 py-1 text-sm font-medium ${status === value ? "bg-brand text-white" : "border border-line bg-white text-muted hover:text-ink"}`}
              >
                {label}
              </Link>
            ))}
          </div>
        </div>
        <InvoiceTable rows={rows} empty="No invoices with this status." />
      </section>
    </div>
  );
}
