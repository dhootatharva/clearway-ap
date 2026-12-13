import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { applyCorrection, type Correction } from "@/lib/pipeline";

const ROLES = ["clerk", "buyer", "controller"];

// A person corrects values the reading missed or got wrong. The rules then
// run again: the person supplies facts, the rules still decide.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { actor?: string; fields?: Correction; note?: string };
  const note = (body.note ?? "").trim();
  if (!body.actor || !ROLES.includes(body.actor)) return NextResponse.json({ error: "Choose a role first." }, { status: 400 });
  if (note.length < 5) return NextResponse.json({ error: "Add a short note saying where the value came from. Every correction is recorded." }, { status: 400 });

  const db = await getDb();
  const [inv] = await db.query<{ status: string; owner: string | null; resolution: string | null }>("SELECT status, owner, resolution FROM invoices WHERE id = $1", [id]);
  if (!inv) return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
  if (inv.status !== "hold" || inv.resolution) return NextResponse.json({ error: "Only an invoice that is on hold can be corrected." }, { status: 409 });
  if (body.actor !== "controller" && inv.owner !== body.actor) {
    return NextResponse.json({ error: `Only the ${inv.owner === "clerk" ? "AP clerk" : inv.owner} or the controller can correct this. Switch role at the top right to try it.` }, { status: 403 });
  }
  try {
    const fields = Object.fromEntries(Object.entries(body.fields ?? {}).map(([k, v]) => [k, String(v ?? "").slice(0, 120)])) as Correction;
    const { changed } = await applyCorrection(id, { actor: body.actor, fields, note: note.slice(0, 500) });
    return NextResponse.json({ ok: true, changed });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not save the correction." }, { status: 400 });
  }
}
