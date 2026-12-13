import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import type { Policy } from "@/lib/types";

const LIMITS: Record<keyof Policy, [number, number]> = {
  tolerance_pct: [0, 20],
  tolerance_abs_cents: [0, 1_000_000],
  duplicate_window_days: [1, 365],
  max_invoice_age_days: [1, 730],
  arithmetic_tolerance_cents: [0, 1000],
  second_approval_over_cents: [0, 100_000_000],
};

export async function PUT(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { actor?: string; note?: string; policy?: Partial<Policy> };
  if (body.actor !== "controller") {
    return NextResponse.json({ error: "Only the controller can change the policy. Switch role at the top right to try it." }, { status: 403 });
  }
  const policy = {} as Policy;
  for (const key of Object.keys(LIMITS) as (keyof Policy)[]) {
    const v = Number(body.policy?.[key]);
    const [min, max] = LIMITS[key];
    if (!Number.isFinite(v) || v < min || v > max) return NextResponse.json({ error: `"${key}" must be between ${min} and ${max}.` }, { status: 400 });
    policy[key] = key === "tolerance_pct" ? v : Math.round(v);
  }
  const db = await getDb();
  // Old versions are never edited: each run records the version it used.
  const [row] = await db.query<{ version: number }>(
    "INSERT INTO policy_versions (policy, created_by, note) VALUES ($1::jsonb, 'controller', $2) RETURNING version",
    [JSON.stringify(policy), (body.note ?? "").slice(0, 200)],
  );
  return NextResponse.json({ version: row.version });
}
