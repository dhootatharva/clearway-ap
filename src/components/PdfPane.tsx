"use client";

// Draws the invoice PDF on the page and can mark where a value was read from.
//
// The browser's built-in PDF viewer cannot be told to highlight anything, so
// the pages are drawn here with pdf.js. A digital PDF carries the position of
// every piece of text, which is what makes the highlight possible. A scan is
// only a picture, so for a scan the page is shown and nothing is marked.

import { useEffect, useRef, useState } from "react";

export type SourceMark = { text: string; page: number | null } | null;

type Box = { left: number; top: number; width: number; height: number };
type TextItem = { str: string; box: Box };
type PageInfo = { width: number; height: number; items: TextItem[] };

/** Letters and digits only, lower case: "Total  Due:" and "total due" compare equal. */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Find `needle` in the page's text and return the boxes that cover it.
 * The page text is the items joined end to end, so a phrase that the PDF
 * stores as several pieces ("Total", "Due", "$4,845.00") is still found.
 */
export function findBoxes(items: TextItem[], needle: string): Box[] {
  const want = squash(needle);
  if (want.length < 2) return [];
  let hay = "";
  const spans: { from: number; to: number; item: TextItem }[] = [];
  for (const item of items) {
    const s = squash(item.str);
    if (!s) continue;
    spans.push({ from: hay.length, to: hay.length + s.length, item });
    hay += s;
  }
  const at = hay.indexOf(want);
  if (at < 0) return [];
  const end = at + want.length;
  return spans
    .filter((sp) => sp.to > at && sp.from < end)
    .map((sp) => {
      // Mark only the matching part of a longer piece of text.
      const len = sp.to - sp.from;
      const a = Math.max(0, at - sp.from) / len;
      const b = Math.min(len, end - sp.from) / len;
      const { left, top, width, height } = sp.item.box;
      return { left: left + width * a, top, width: width * (b - a), height };
    });
}

export function PdfPane({ url, mark }: { url: string; mark: SourceMark }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let doc: { destroy: () => Promise<void> } | null = null;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        const pdf = await pdfjs.getDocument({ url }).promise;
        doc = pdf;
        // Leave room for the scroll bar so the page never scrolls sideways.
        const width = (holder.current?.clientWidth ?? 600) - 18;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const infos: PageInfo[] = [];
        const draw: (() => Promise<void>)[] = [];
        // Longer documents are never read, so only the first ten pages are drawn.
        for (let n = 1; n <= Math.min(pdf.numPages, 10); n++) {
          const page = await pdf.getPage(n);
          const base = page.getViewport({ scale: 1 });
          const view = page.getViewport({ scale: (width - 2) / base.width });
          const content = await page.getTextContent();
          const items: TextItem[] = [];
          for (const it of content.items) {
            if (!("str" in it) || !it.str.trim()) continue;
            const t = pdfjs.Util.transform(view.transform, it.transform);
            const h = Math.hypot(t[2], t[3]);
            items.push({ str: it.str, box: { left: t[4], top: t[5] - h, width: it.width * view.scale, height: h * 1.15 } });
          }
          infos.push({ width: view.width, height: view.height, items });
          draw.push(async () => {
            const canvas = canvases.current[n - 1];
            if (!canvas) return;
            canvas.width = Math.floor(view.width * dpr);
            canvas.height = Math.floor(view.height * dpr);
            await page.render({ canvas, viewport: view, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] }).promise;
          });
        }
        if (cancelled) return;
        setPages(infos);
        // The canvases exist only after React has drawn the page frames.
        requestAnimationFrame(() => {
          if (!cancelled) draw.forEach((d) => d().catch(() => {}));
        });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      doc?.destroy().catch(() => {});
    };
  }, [url]);

  // Where the marked text sits: on the page the reader named, else wherever it is found.
  let found: { page: number; boxes: Box[] } | null = null;
  if (mark && pages.length) {
    const order = pages.map((_, i) => i);
    if (mark.page && mark.page <= pages.length) order.sort((a, b) => Number(b === mark.page! - 1) - Number(a === mark.page! - 1));
    for (const i of order) {
      const boxes = findBoxes(pages[i].items, mark.text);
      if (boxes.length) {
        found = { page: i, boxes };
        break;
      }
    }
  }
  const isScan = pages.length > 0 && pages.every((p) => p.items.length === 0);
  const firstBox = found ? `${found.page}:${found.boxes[0].top}` : null;

  useEffect(() => {
    if (!firstBox) return;
    holder.current?.querySelector("[data-mark]")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [firstBox]);

  // If pdf.js cannot load, fall back to the browser's own viewer.
  if (failed) return <iframe title="The invoice document" src={`${url}#toolbar=0&navpanes=0&view=FitH`} className="h-[78vh] w-full rounded-lg border border-line bg-white" />;

  return (
    <div>
      <div ref={holder} className="h-[78vh] w-full overflow-y-auto overflow-x-hidden rounded-lg border border-line bg-white" aria-label="The invoice document">
        {pages.length === 0 && <div className="skeleton h-full w-full" />}
        {pages.map((p, i) => (
          <div key={i} className="relative border-b border-line last:border-0" style={{ width: p.width, height: p.height }}>
            <canvas ref={(el) => { canvases.current[i] = el; }} style={{ width: p.width, height: p.height }} />
            {found?.page === i &&
              found.boxes.map((b, k) => (
                <span
                  key={k}
                  data-mark={k === 0 ? "" : undefined}
                  className="pointer-events-none absolute rounded-sm bg-warn/30 ring-2 ring-warn"
                  style={{ left: b.left - 3, top: b.top - 2, width: b.width + 6, height: b.height + 4 }}
                />
              ))}
          </div>
        ))}
      </div>
      {mark && pages.length > 0 && (
        <p className="mt-2 text-xs text-muted" aria-live="polite">
          {found
            ? `Marked on page ${found.page + 1}: where this value was read from.`
            : isScan
              ? "This is a scanned image, so the exact spot cannot be marked. The text it was read from is shown beside the value."
              : "This text could not be located on the page, so nothing is marked."}
        </p>
      )}
    </div>
  );
}
