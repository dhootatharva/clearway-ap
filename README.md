# Clearway AP

Invoice processing for a fictional US freight company (Northline Freight). A PDF invoice goes in; an approve, hold or reject decision comes out, with the reason and the next step.

**The AI reads. The rules decide. A person handles what neither can be sure of.**

Live: https://clearway-ap.vercel.app

## Run it

```
npm install
npm run dev
```

Open http://localhost:3000. With no `DATABASE_URL` set, data is kept in a local folder (`.data/`), so no accounts are needed.

The reading step calls the Claude API. Sign in with `ant auth login`, or set `ANTHROPIC_API_KEY` in `.env.local`. Without either, every run stops at the reading step and is sent to a person, which is the designed failure behaviour.

| Setting | Default | What it does |
|---|---|---|
| `DATABASE_URL` | not set | Use a hosted Postgres database instead of the local folder |
| `CLEARWAY_MODEL` | `claude-sonnet-5-5` | Model used to read the invoice. Chosen from the comparison on the Accuracy page |
| `CLEARWAY_EFFORT` | `low` | Effort level for the reading call |
| `CLEARWAY_DAILY_LIMIT` | `300` | Most invoices processed in any 24 hours, to cap model spend on a public link |
| `CLEARWAY_READER` | not set | `rehearsal` makes sample invoices use their stored correct reading, with no AI call. For testing the rest of the system only; it is labelled on screen |

`npm run dev:rehearsal` starts the app in rehearsal mode. `npm test` runs the tests (69, covering the rules, money handling, the text cross-check and the PDF highlight).

## Measuring accuracy

```
npm run eval -- labelled 3     # 14 hand-labelled invoices, 3 readings each
npm run eval -- stress 1       # 48 generated invoices in varied formats and scan qualities
npm run eval -- stress 1 rescore   # re-run the rules on saved readings, no model calls
```

Set `CLEARWAY_MODEL` to compare models. Results are merged into `data/accuracy.json` and shown on the Accuracy page. `python scripts/make_stress.py` (run from `scripts/`) regenerates the stress set.

## How it works

Six stages, each saved to the database as it happens and shown live in the browser:

1. **Received** (code): file type, size, page count, scan or digital.
2. **Reading** (AI): the only step that uses a model. Returns fixed fields, each with a confidence level and the text it was read from, plus any other labelled details on the document. A digital PDF's values are cross-checked against the PDF's own text. A scan is read twice and the readings compared.
3. **Checking** (rules): is it an invoice, required details, arithmetic, approved vendor, bank details, date.
4. **Matching** (rules): find the purchase order by number or by reference.
5. **Comparing** (rules): duplicates, extra charges against the contract, amount against what is left on the PO, approval limit.
6. **Deciding** (rules): approve, hold for a named owner, or reject.

Rules live in `src/lib/rules.ts` and are plain code with tests. Limits are on the Policy page and are versioned.

On the run screen, "Show source" marks where a value sits on the PDF (digital PDFs only; a scan has no text to locate). A held invoice can be corrected or released by its owner with a written reason, and every action is on the audit trail.

## Known limits

- No logins. The role is chosen from a menu, and anyone with the link can reset the demo data or change the policy.
- An invoice that could not be read at all can only be approved or rejected by a person, not typed in.
- Tax is checked for arithmetic and against a 16% ceiling, not against the rate for the place. Detention hours are taken as the vendor states them.
- "Approved" means ready for a payment run. Nothing moves money.

## Test data

`data/seed.json` holds vendors, purchase orders, rate cards, exchange rates, history and 14 invoice definitions with their expected outcome. `scripts/make_invoices.py` turns those into the PDFs in `samples/`.

## Putting it online

The pages and the API are one Next.js app, so there is one thing to deploy.

1. Create a Postgres database (Neon's free tier is enough) and copy its connection string.
2. Import the repository into Vercel.
3. In the Vercel project's environment variables set `DATABASE_URL` to the connection string and `ANTHROPIC_API_KEY` to a Claude API key. Set a monthly spend limit on that key in the Claude Console, because the link is public.
4. Deploy. Tables and starting data are created on the first request.

The local embedded database cannot be used on Vercel, so `DATABASE_URL` is required there. Limits built in for a public link: 4 MB and 10 pages per file, 80 runs an hour, and `CLEARWAY_DAILY_LIMIT` runs a day (default 300).

## Assumptions

Listed on the Policy page in the app (`src/app/policy/page.tsx`).
