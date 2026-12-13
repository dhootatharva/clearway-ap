import { PolicyForm } from "@/components/PolicyForm";
import { clock } from "@/lib/format";
import { getPolicyVersions } from "@/lib/queries";
import { getRole } from "@/lib/role";

export const dynamic = "force-dynamic";

const RULES: [string, string, string][] = [
  ["Is this an invoice?", "Statements and other documents are set aside for the clerk.", "Hold"],
  ["Currency", "Purchase orders and limits are in US dollars. An invoice in the vendor's own currency is converted at the finance rate, checked in dollars, and the conversion is shown on the decision. A currency that does not match the vendor record, or has no rate on file, goes to a person.", "Flag / Hold"],
  ["Required details present", "Vendor, invoice number, date and total must be found, the total must be above zero, and those and the PO number must be read with confidence. A missing or doubtful value is never guessed.", "Hold"],
  ["The numbers add up", "Each line must equal quantity times rate, and line items plus tax must equal the printed total. Tax above 16% of the charges is held as more than any sales tax rate.", "Hold"],
  ["Vendor is approved", "The vendor must be on the approved vendor list. A name that was read with doubt goes to a person instead of being rejected.", "Reject / Hold"],
  ["Bank details match", "The account on the invoice must match the vendor record. If it does not, nothing is paid until the controller has confirmed the change with the vendor by phone.", "Hold"],
  ["Invoice date is sensible", "A real calendar date, not in the future and not older than the limit below.", "Hold"],
  ["Purchase order found", "By printed PO number, or worked out from a reference. An amount-only match or a tie between POs goes to a person.", "Hold"],
  ["Not a duplicate", "Same number and amount is an exact duplicate. A look-alike number (INV-0042 and 42) with the same amount is a likely duplicate.", "Reject / Hold"],
  ["Extra charges are within contract", "Fuel surcharge, detention and lumper fees are checked against the vendor's contract rate card. Fuel surcharge and lumper limits apply once per invoice, however many lines the charge is split over.", "Hold"],
  ["Amount fits the purchase order", "Base charges are compared with what is left on the PO after earlier invoices, within tolerance.", "Hold"],
  ["Within the automatic approval limit", "Large invoices always get a second person.", "Hold"],
];

const ASSUMPTIONS = [
  "The AI only reads the document. Every decision is made by the fixed rules on this page.",
  "A digital PDF's reading is checked against the PDF's own text. A scan has no text to check against, so it is read twice and any value the two readings disagree on goes to a person.",
  "A person can correct a value on a held invoice. The correction is recorded, and the same rules then decide again.",
  "Extra charges are recognised by the words on the line (detention, fuel surcharge, lumper) as well as by the AI's label, so a wrong label cannot skip a contract check.",
  "\"Approved\" means ready for the next payment run. This system does not move money.",
  "One invoice per PDF, up to 10 pages.",
  "Exchange rates are a dated table kept by finance. An invoice is converted at the rate in force on its invoice date. Rates are not fetched live, so the same invoice always converts to the same amount, and the rate used is saved with the decision. A plain \"$\" with no currency code is read as the vendor's usual currency.",
  "Every labelled detail on the document is captured with the text it was read from, and matched to a standard list of freight and payment fields. Details not on the list are kept and marked.",
  "A purchase order's value covers base charges before tax. Contract-rate extras such as fuel surcharge are checked against the rate card and do not use up the PO.",
  "Tax is checked for arithmetic and against a ceiling of 16% of the charges. It is not checked against the correct rate for the place.",
  "An invoice counts against its PO only once it is approved.",
  "Roles are chosen from the menu at the top right. There are no real logins in this demonstration.",
  "Vendors, purchase orders, rate cards and history are test data standing in for the finance system.",
];

export default async function PolicyPage() {
  const [versions, role] = await Promise.all([getPolicyVersions(), getRole()]);
  const current = versions[0];
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Policy and assumptions</h1>
        <p className="mt-1 max-w-3xl text-muted">The rules every invoice is checked against, the limits the controller can change, and the assumptions this system makes. Every decision records the policy version it was made under.</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <PolicyForm key={current.version} policy={current.policy} version={current.version} role={role} />
        <div className="space-y-6">
          <section className="rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-4 py-3 text-sm font-semibold">Assumptions</h2>
            <ul className="list-disc space-y-1.5 px-4 py-3 pl-9 text-sm">
              {ASSUMPTIONS.map((a) => <li key={a}>{a}</li>)}
            </ul>
          </section>
          <section className="rounded-lg border border-line bg-white">
            <h2 className="border-b border-line px-4 py-3 text-sm font-semibold">Version history</h2>
            <ul className="divide-y divide-line text-sm">
              {versions.map((v) => (
                <li key={v.version} className="px-4 py-2.5">
                  <span className="font-medium">Version {v.version}</span> <span className="text-muted">· {clock(v.created_at)} · {v.note || "No reason given"}</span>
                  <p className="text-xs text-muted">
                    Tolerance {v.policy.tolerance_pct}% up to ${(v.policy.tolerance_abs_cents / 100).toLocaleString()} · approval limit ${(v.policy.second_approval_over_cents / 100).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
      <section>
        <h2 className="mb-3 text-base font-semibold">The checks, in the order they run</h2>
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5 font-medium">Check</th>
                <th className="px-4 py-2.5 font-medium">What it looks at</th>
                <th className="px-4 py-2.5 font-medium">If it fails</th>
              </tr>
            </thead>
            <tbody>
              {RULES.map(([name, what, fail]) => (
                <tr key={name} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5 font-medium whitespace-nowrap">{name}</td>
                  <td className="px-4 py-2.5 text-muted">{what}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{fail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
