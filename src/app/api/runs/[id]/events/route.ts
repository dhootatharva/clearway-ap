import { getDb } from "@/lib/db";
import type { RunEvent } from "@/lib/queries";

export const maxDuration = 150;

// Server-sent events: one long reply that pushes each stage update as it is
// saved. The saved events are the truth; this only delivers them. A browser
// that reconnects says which event it saw last and gets the rest.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await getDb();
  const url = new URL(request.url);
  let last = Number(request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? 0) || 0;
  const encoder = new TextEncoder();
  const deadline = Date.now() + 140_000;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      try {
        send("retry: 1000\n\n");
        while (Date.now() < deadline && !request.signal.aborted) {
          const events = await db.query<RunEvent>(
            "SELECT seq, stage, status, summary, detail, at FROM run_events WHERE run_id = $1 AND seq > $2 ORDER BY seq",
            [id, last],
          );
          for (const e of events) {
            send(`id: ${e.seq}\nevent: stage\ndata: ${JSON.stringify(e)}\n\n`);
            last = e.seq;
          }
          const [run] = await db.query<{ status: string }>("SELECT status FROM runs WHERE id = $1", [id]);
          if (!run) break;
          if (run.status === "done" || run.status === "failed") {
            const more = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM run_events WHERE run_id = $1 AND seq > $2", [id, last]);
            if (more[0].n === 0) {
              send(`event: end\ndata: ${JSON.stringify({ status: run.status })}\n\n`);
              break;
            }
          }
          await new Promise((r) => setTimeout(r, 120));
        }
      } catch {
        // The browser went away or the database hiccuped; it will reconnect.
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
