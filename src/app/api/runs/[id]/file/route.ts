import { getDb } from "@/lib/db";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await getDb();
  const rows = await db.query<{ name: string; bytes: Uint8Array }>(
    "SELECT f.name, f.bytes FROM files f JOIN invoices i ON i.file_id = f.id JOIN runs r ON r.invoice_id = i.id WHERE r.id = $1",
    [id],
  );
  if (rows.length === 0) return new Response("Not found", { status: 404 });
  const safe = rows[0].name.replace(/[^\w.\- ]/g, "_");
  return new Response(Buffer.from(rows[0].bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${safe}"`,
      "Cache-Control": "private, max-age=3600",
      // An upload is only ever shown as a PDF, never run as a web page.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
