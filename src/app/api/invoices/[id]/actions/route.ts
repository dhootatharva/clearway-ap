import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { applyAction } from "@/lib/pipeline";

const ROLES = ["clerk", "buyer", "controller"];

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { actor?: string; action?: string; note?: string };
  const note = (body.note ?? "").trim();
  if (!body.actor || !ROLES.includes(body.actor)) return NextResponse.json({ error: "Choose a role first." }, { status: 400 });
  if (!["approve", "reject", "request_info"].includes(body.action ?? "")) return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  if (note.length < 5) return NextResponse.json({ error: "Add a short note saying why. Every action is recorded." }, { status: 400 });

  const db = await getDb();
  const [inv] = await db.query<{ status: string; owner: string | null }>("SELECT status, owner FROM invoices WHERE id = $1", [id]);
  if (!inv) return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
  if (inv.status === "processing") return NextResponse.json({ error: "This invoice is still being processed." }, { status: 409 });
  // Separation of duties: a hold is cleared by its owner; only the controller
  // can step in on someone else's, or overturn a finished decision.
  const allowed = body.actor === "controller" || (inv.status === "hold" && inv.owner === body.actor);
  if (!allowed) {
    const who = inv.status === "hold" && inv.owner !== "controller" ? `the ${inv.owner === "clerk" ? "AP clerk" : inv.owner} or the controller` : "the controller";
    return NextResponse.json({ error: `Only ${who} can do this. Switch role at the top right to try it.` }, { status: 403 });
  }
  await applyAction(id, { actor: body.actor, action: body.action as "approve" | "reject" | "request_info", note: note.slice(0, 500) });
  return NextResponse.json({ ok: true });
}
