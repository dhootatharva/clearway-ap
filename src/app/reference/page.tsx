import { seedFx } from "@/lib/fixtures";
import { fmt } from "@/lib/money";
import { getReference } from "@/lib/queries";

export const dynamic = "force-dynamic";

export default async function ReferencePage() {
  const { vendors, pos, rateCards } = await getReference();
  const name = (id: string) => vendors.find((v) => v.id === id)?.name ?? id;
  const th = "px-4 py-2.5 font-medium";
  const head = "border-b border-line text-left text-xs uppercase tracking-wide text-muted";
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Reference data</h1>
        <p className="mt-1 max-w-3xl text-muted">What invoices are checked against. In a real deployment this comes from the finance system; here it is test data. Balances update as invoices are approved.</p>
      </div>

      <section>
        <h2 className="mb-3 text-base font-semibold">Purchase orders</h2>
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead>
              <tr className={head}>
                <th className={th}>PO</th><th className={th}>Vendor</th><th className={th}>For</th><th className={th}>Reference</th>
                <th className={`${th} text-right`}>Value</th><th className={`${th} text-right`}>Billed</th><th className={`${th} text-right`}>Left</th>
              </tr>
            </thead>
            <tbody>
              {pos.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 font-mono text-xs">{p.id}</td>
                  <td className="px-4 py-2">{name(p.vendor_id)}</td>
                  <td className="px-4 py-2 text-muted">{p.description}</td>
                  <td className="px-4 py-2 font-mono text-xs">{p.ref || "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmt(p.amount_cents)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{fmt(p.billed_cents)}</td>
                  <td className={`px-4 py-2 text-right tabular-nums ${p.amount_cents - p.billed_cents <= 0 ? "text-muted" : "font-medium"}`}>{fmt(p.amount_cents - p.billed_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 text-base font-semibold">Approved vendors</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead><tr className={head}><th className={th}>Vendor</th><th className={th}>Type</th><th className={th}>Bills in</th><th className={th}>Account ending</th></tr></thead>
              <tbody>
                {vendors.map((v) => (
                  <tr key={v.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 font-medium">{v.name}</td>
                    <td className="px-4 py-2 text-muted">{v.category}</td>
                    <td className="px-4 py-2 text-muted">{v.currency}</td>
                    <td className="px-4 py-2 font-mono text-xs">{v.bank_last4}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">
            Exchange rates set by finance, latest of {Object.values(seedFx)[0]?.length ?? 0} dated rates each: {Object.entries(seedFx).map(([code, rates]) => { const r = [...rates].sort((a, b) => (a.as_of < b.as_of ? 1 : -1))[0]; return `1 ${code} = ${r.usd_per_unit} USD (from ${r.as_of})`; }).join("; ")}. An invoice in a vendor&apos;s own currency is converted at the rate in force on its invoice date before it is compared with a purchase order.
          </p>
        </section>
        <section>
          <h2 className="mb-3 text-base font-semibold">Contract rate cards</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead><tr className={head}><th className={th}>Carrier</th><th className={th}>Detention</th><th className={th}>Fuel surcharge</th><th className={th}>Lumper fee</th></tr></thead>
              <tbody>
                {rateCards.map((r) => (
                  <tr key={r.vendor_id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 font-medium">{name(r.vendor_id)}</td>
                    <td className="px-4 py-2">{r.detention_free_hours} hrs free, then {fmt(r.detention_rate_cents)} an hour</td>
                    <td className="px-4 py-2">Up to {r.fuel_surcharge_max_pct}% of linehaul</td>
                    <td className="px-4 py-2">Up to {fmt(r.lumper_max_cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Carriers without a rate card cannot bill extra charges automatically; those go to the buyer.</p>
        </section>
      </div>
    </div>
  );
}
