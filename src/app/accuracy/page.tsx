import store from "../../../data/accuracy.json";
import { OWNER_LABEL } from "@/lib/format";
import { MODEL } from "@/lib/reader";

export const dynamic = "force-dynamic";

interface Run {
  outcome: string;
  owner: string | null;
  rule: string | null;
  verdict: "correct" | "wrong_approval" | "unnecessary_stop" | "wrong_reason";
  decision_correct: boolean;
  field_errors: { field: string; expected: string | null; got: string | null }[];
}
interface Result {
  set: string;
  generated_at: string;
  model: string;
  effort: string;
  repeats: number;
  totals: {
    invoices: number;
    runs: number;
    decisions_correct: number;
    wrong_approvals: number;
    unnecessary_stops: number;
    wrong_reasons: number;
    invoices_consistent: number;
    fields_correct: number;
    fields_total: number;
    errors: number;
    cost_usd: number;
    cost_per_invoice_usd: number | null;
    median_ms: number | null;
    slowest_ms: number | null;
  };
  by_kind: { kind: string; runs: number; correct: number; wrong_approvals: number }[];
  fields: { name: string; correct: number; total: number }[];
  samples: { key: string; title: string; file: string; kind: string; expected: { outcome: string; owner: string | null }; runs: Run[] }[];
}

const results = (store as unknown as { results: Record<string, Result> }).results;
const MODEL_NAME: Record<string, string> = { "claude-opus-5-5": "Claude Opus 5.5", "claude-sonnet-5-5": "Claude Sonnet 5.5", "claude-haiku-5-5": "Claude Haiku 5.5" };
const ORDER = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
const OUTCOME: Record<string, string> = { approved: "Approve", hold: "Hold", rejected: "Reject" };
const describe = (outcome: string, owner?: string | null) => `${OUTCOME[outcome] ?? outcome}${outcome === "hold" && owner ? ` for ${OWNER_LABEL[owner] ?? owner}` : ""}`;

// What the testing found. Kept here, next to the numbers, because finding and
// fixing these is the reason to have a test set at all.
const FOUND = [
  ["A port terminal's \"chassis rental\" was held as an unapproved freight add-on.", "The reader labelled it an add-on charge, and the rule then demanded a contract rate that this kind of vendor does not have. Add-on labels now only count on an invoice that has a freight move on it."],
  ["Fuel priced to a fraction of a cent ($3.365 a gallon) was held as a maths error.", "Rates were stored in whole cents, so quantity times rate was out by rounding. Rates are now kept to a hundredth of a cent, and the line check is exact."],
  ["An invoice with no PO number stopped matching its purchase order.", "After the reader was asked to capture more details, it sometimes filed the truck unit number under \"other details\" instead of \"references\". The matching rule now looks in both."],
  ["On a heavy scan, the smallest model read PO 7750 as 7756, the same way both times.", "Reading a scan twice only catches an unstable reading, not a mistake made twice. The invoice was still stopped, because PO 7756 does not exist. This is why the checks do not rely on any single safeguard."],
];

function Tile({ label, value, sub, good }: { label: string; value: string; sub: string; good?: boolean }) {
  return (
    <div className="rounded-lg border border-line bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${good === undefined ? "" : good ? "text-ok" : "text-bad"}`}>{value}</p>
      <p className="mt-0.5 text-xs text-muted">{sub}</p>
    </div>
  );
}

const th = "px-4 py-2.5 font-medium";
const head = "border-b border-line text-left text-xs uppercase tracking-wide text-muted";

export default function AccuracyPage() {
  const model = results[`labelled|${MODEL}`] && results[`stress|${MODEL}`] ? MODEL : (ORDER.find((m) => results[`labelled|${m}`] && results[`stress|${m}`]) ?? MODEL);
  const labelled = results[`labelled|${model}`];
  const stress = results[`stress|${model}`];
  if (!labelled || !stress) {
    return (
      <div className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">Accuracy</h1>
        <p className="text-muted">No measurements have been saved yet. Run the accuracy test (see the README) to fill this page.</p>
      </div>
    );
  }
  const sets = [labelled, stress];
  const sum = (f: (t: Result["totals"]) => number) => sets.reduce((n, r) => n + f(r.totals), 0);
  const runs = sum((t) => t.runs);
  const correct = sum((t) => t.decisions_correct);
  const wrongApprovals = sum((t) => t.wrong_approvals);
  const stops = sum((t) => t.unnecessary_stops);
  const fieldsCorrect = sum((t) => t.fields_correct);
  const fieldsTotal = sum((t) => t.fields_total);
  const when = new Date(Math.max(...sets.map((r) => Date.parse(r.generated_at)))).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const models = ORDER.filter((m) => results[`labelled|${m}`] || results[`stress|${m}`]);
  const mismatches = sets.flatMap((r) => r.samples.flatMap((s) => s.runs.flatMap((run, i) => run.field_errors.map((f) => ({ ...f, title: s.title, kind: s.kind, run: i + 1, changed: !run.decision_correct })))));
  const fieldRows = labelled.fields.map((f) => {
    const other = stress.fields.find((x) => x.name === f.name);
    return { name: f.name, correct: f.correct + (other?.correct ?? 0), total: f.total + (other?.total ?? 0) };
  });
  for (const f of stress.fields) if (!fieldRows.some((r) => r.name === f.name)) fieldRows.push(f);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Accuracy</h1>
        <p className="mt-1 max-w-3xl text-muted">
          How often the system gets the right answer, measured rather than claimed. Every test invoice has a known correct reading and a known correct decision. Each is read by the model exactly as a live invoice would be, and scored against both.
        </p>
        <p className="mt-1 text-sm text-muted">
          Results below are for {MODEL_NAME[model] ?? model}, the model in use. Last measured {when}. {runs} test runs across {labelled.totals.invoices + stress.totals.invoices} invoices.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Tile label="Correct decisions" value={`${correct} of ${runs}`} sub="Right outcome, right owner, right reason" good={correct === runs} />
        <Tile label="Wrong approvals" value={String(wrongApprovals)} sub="Approved when it should have been stopped" good={wrongApprovals === 0} />
        <Tile label="Unnecessary stops" value={String(stops)} sub="Sent to a person when it was fine" good={stops === 0} />
        <Tile label="Fields read correctly" value={`${((fieldsCorrect / fieldsTotal) * 100).toFixed(1)}%`} sub={`${fieldsCorrect} of ${fieldsTotal} fields checked`} />
        <Tile
          label="Per invoice"
          value={stress.totals.median_ms === null ? "—" : `${(stress.totals.median_ms / 1000).toFixed(1)} s`}
          sub={`Typical reading time. About $${(stress.totals.cost_per_invoice_usd ?? 0).toFixed(3)} in model cost`}
        />
      </div>

      <section className="rounded-lg border border-line bg-info-wash p-4 text-sm">
        <h2 className="font-semibold">What this does and does not show</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Two test sets. <strong>{labelled.totals.invoices} hand-labelled invoices</strong>, each built around one problem, with the expected decision written by hand and read {labelled.repeats} times each to check the answer is stable.{" "}
            <strong>{stress.totals.invoices} generated invoices</strong> that print the same kinds of invoice in different layouts, date formats, PO labels, money formats and scan qualities, to find where the reading breaks.
          </li>
          <li>All of these were written for this demonstration. They show the system handles the cases it was designed for and survives format changes. They do not show how it performs on a real company&apos;s invoices.</li>
          <li>&quot;Wrong approvals&quot; is the number that matters most. An unnecessary stop costs a person a few minutes; a wrong approval pays money that should not be paid.</li>
          <li>Before going live, the same test would be run on a few hundred real past invoices with known outcomes, and repeated whenever the model, the instructions or the rules change.</li>
        </ul>
      </section>

      <section>
        <h2 className="mb-1 text-base font-semibold">Which model reads the invoices, and why</h2>
        <p className="mb-3 max-w-3xl text-sm text-muted">The same two test sets were run on three models. The model in use is the cheapest one that made no mistakes.</p>
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead>
              <tr className={head}>
                <th className={th}>Model</th>
                <th className={th}>Hand-labelled set</th>
                <th className={th}>Stress set</th>
                <th className={th}>Wrong approvals</th>
                <th className={th}>Fields correct</th>
                <th className={`${th} text-right`}>Cost per invoice</th>
                <th className={`${th} text-right`}>Typical time</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => {
                const a = results[`labelled|${m}`];
                const b = results[`stress|${m}`];
                const both = [a, b].filter(Boolean) as Result[];
                const fc = both.reduce((n, r) => n + r.totals.fields_correct, 0);
                const ft = both.reduce((n, r) => n + r.totals.fields_total, 0);
                const cell = (r?: Result) => (r ? `${r.totals.decisions_correct} of ${r.totals.runs}` : "Not run");
                const full = (r?: Result) => !r || r.totals.decisions_correct === r.totals.runs;
                return (
                  <tr key={m} className={`border-b border-line last:border-0 ${m === model ? "bg-ok-wash" : ""}`}>
                    <td className="px-4 py-2.5 font-medium">
                      {MODEL_NAME[m] ?? m}
                      {m === model && <span className="ml-2 rounded bg-ok px-1.5 py-0.5 text-[11px] font-semibold text-white">in use</span>}
                    </td>
                    <td className={`px-4 py-2.5 tabular-nums ${full(a) ? "" : "font-medium text-warn"}`}>{cell(a)}</td>
                    <td className={`px-4 py-2.5 tabular-nums ${full(b) ? "" : "font-medium text-warn"}`}>{cell(b)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{both.reduce((n, r) => n + r.totals.wrong_approvals, 0)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{ft ? `${((fc / ft) * 100).toFixed(1)}%` : "—"}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b?.totals.cost_per_invoice_usd != null ? `$${b.totals.cost_per_invoice_usd.toFixed(4)}` : "—"}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b?.totals.median_ms != null ? `${(b.totals.median_ms / 1000).toFixed(1)} s` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-2 max-w-3xl text-xs text-muted">
          Cost and time are from the stress set, where a third of the invoices are scans and scans are read twice. The smallest model is far cheaper and never approved anything wrongly, but it misread two heavy or sideways scans; the checks stopped both for the wrong reason. At large volume the sensible design is to use it for clean digital PDFs and a larger model for scans.
        </p>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 text-base font-semibold">Stress set, by kind of document</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead>
                <tr className={head}>
                  <th className={th}>Document</th>
                  <th className={`${th} text-right`}>Correct decisions</th>
                  <th className={`${th} text-right`}>Wrong approvals</th>
                </tr>
              </thead>
              <tbody>
                {stress.by_kind.map((k) => (
                  <tr key={k.kind} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">{k.kind === "digital" ? "Digital PDF, varied formats" : k.kind.charAt(0).toUpperCase() + k.kind.slice(1)}</td>
                    <td className={`px-4 py-2 text-right tabular-nums ${k.correct === k.runs ? "" : "font-medium text-warn"}`}>
                      {k.correct} of {k.runs}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{k.wrong_approvals}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">A heavy scan is low resolution with more blur and noise. A sideways scan was fed into the scanner turned a quarter turn. The set has no multi-page, handwritten or photographed invoices.</p>
        </section>

        <section>
          <h2 className="mb-3 text-base font-semibold">By field</h2>
          <div className="overflow-x-auto rounded-lg border border-line bg-white">
            <table className="w-full text-sm">
              <thead>
                <tr className={head}>
                  <th className={th}>Field</th>
                  <th className={`${th} text-right`}>Read correctly</th>
                </tr>
              </thead>
              <tbody>
                {fieldRows.map((f) => (
                  <tr key={f.name} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">{f.name}</td>
                    <td className={`px-4 py-2 text-right tabular-nums ${f.correct === f.total ? "" : "font-medium text-warn"}`}>
                      {f.correct} of {f.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">
            A field left empty because it is blank or unreadable on the document counts as correct; filling it in would be a guess.
            {mismatches.length > 0 &&
              ` The ${mismatches.length} ${mismatches.length === 1 ? "mismatch is" : "mismatches are"} in ${[...new Set(mismatches.map((m) => m.field.toLowerCase()))].join(", ")}${mismatches.some((m) => m.changed) ? "." : ", and none changed a decision."}`}
          </p>
        </section>
      </div>

      <section>
        <h2 className="mb-1 text-base font-semibold">What the testing found</h2>
        <p className="mb-3 max-w-3xl text-sm text-muted">The first run of the stress set scored 46 of 48. These are the faults it exposed, all now fixed and covered by tests. None was a wrong approval.</p>
        <ol className="divide-y divide-line rounded-lg border border-line bg-white">
          {FOUND.map(([what, fix], i) => (
            <li key={i} className="px-4 py-3 text-sm">
              <p className="font-medium">{what}</p>
              <p className="mt-0.5 text-muted">{fix}</p>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h2 className="mb-3 text-base font-semibold">Hand-labelled set, by invoice</h2>
        <div className="overflow-x-auto rounded-lg border border-line bg-white">
          <table className="w-full text-sm">
            <thead>
              <tr className={head}>
                <th className={th}>Test invoice</th>
                <th className={th}>Correct decision</th>
                <th className={th}>Decisions right</th>
              </tr>
            </thead>
            <tbody>
              {labelled.samples.map((s) => {
                const right = s.runs.filter((r) => r.decision_correct).length;
                return (
                  <tr key={s.key} className="border-b border-line last:border-0">
                    <td className="px-4 py-2.5">
                      <span className="font-medium">{s.title}</span>
                      <span className="ml-2 text-xs text-muted">{s.kind}</span>
                    </td>
                    <td className="px-4 py-2.5">{describe(s.expected.outcome, s.expected.owner)}</td>
                    <td className={`px-4 py-2.5 font-medium tabular-nums ${right === s.runs.length ? "text-ok" : "text-bad"}`}>
                      {right === s.runs.length ? "✓" : "✕"} {right} of {s.runs.length}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
