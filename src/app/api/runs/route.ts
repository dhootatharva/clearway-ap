import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { samples } from "@/lib/fixtures";
import { createRun, executeRun, MAX_FILE_BYTES } from "@/lib/pipeline";

// Long enough for the model call, which runs after the reply is sent.
export const maxDuration = 120;

const RUNS_PER_HOUR = 80;
const RUNS_PER_DAY = Number(process.env.CLEARWAY_DAILY_LIMIT) || 300;

export async function POST(request: Request) {
  const db = await getDb();
  // The link is public and every run costs money, so there are two ceilings.
  const [{ n, day }] = await db.query<{ n: number; day: number }>(
    "SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS n, count(*)::int AS day FROM runs WHERE created_at > now() - interval '24 hours'",
  );
  if (n >= RUNS_PER_HOUR) {
    return NextResponse.json({ error: "This demo is limited to 80 invoices an hour. Please try again shortly." }, { status: 429 });
  }
  if (day >= RUNS_PER_DAY) {
    return NextResponse.json({ error: `This demo is limited to ${RUNS_PER_DAY} invoices a day. Please try again tomorrow.` }, { status: 429 });
  }

  let bytes: Buffer;
  let name: string;
  let source: "upload" | "sample" = "upload";
  let sampleKey: string | undefined;

  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json()) as { sample?: string };
    const spec = samples.find((s) => s.key === body.sample);
    if (!spec) return NextResponse.json({ error: "Unknown sample invoice." }, { status: 400 });
    bytes = await readFile(path.join(process.cwd(), "samples", spec.file));
    name = spec.file;
    source = "sample";
    sampleKey = spec.key;
  } else {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Choose a PDF file to upload." }, { status: 400 });
    if (file.size > MAX_FILE_BYTES) return NextResponse.json({ error: "That file is larger than 8 MB." }, { status: 413 });
    if (file.size === 0) return NextResponse.json({ error: "That file is empty." }, { status: 400 });
    bytes = Buffer.from(await file.arrayBuffer());
    name = file.name.slice(0, 120) || "invoice.pdf";
  }

  const { runId } = await createRun({ bytes, name, source, sampleKey });
  // Reply now; do the work in the background. The run page watches the events.
  after(() => executeRun(runId));
  return NextResponse.json({ runId }, { status: 202 });
}
