"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

export interface SampleCard {
  key: string;
  title: string;
  blurb: string;
  demo: boolean;
  kind: string;
}

export function StartRun({ samples }: { samples: SampleCard[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [showMore, setShowMore] = useState(false);

  async function start(init: RequestInit, label: string) {
    setBusy(label);
    setError(null);
    try {
      const res = await fetch("/api/runs", { method: "POST", ...init });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Could not start.");
      router.push(`/runs/${body.runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start.");
      setBusy(null);
    }
  }

  function upload(file: File | undefined | null) {
    if (!file || busy !== null) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setError("Please choose a PDF file.");
      return;
    }
    // Checked here as well as on the server, so the message is a clear one.
    if (file.size > 4 * 1024 * 1024) {
      setError("That file is larger than 4 MB. Please choose a smaller PDF.");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    void start({ body: form }, "upload");
  }

  const runSample = (key: string) => start({ headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sample: key }) }, key);
  const demo = samples.filter((s) => s.demo);
  const more = samples.filter((s) => !s.demo);

  const card = (s: SampleCard) => (
    <button
      key={s.key}
      type="button"
      disabled={busy !== null}
      onClick={() => runSample(s.key)}
      className="group flex flex-col rounded-lg border border-line bg-white p-4 text-left transition hover:border-brand hover:shadow-sm disabled:opacity-60"
    >
      <span className="text-xs font-medium uppercase tracking-wide text-muted">{s.kind}</span>
      <span className="mt-1 font-semibold text-ink">{s.title}</span>
      <span className="mt-1 flex-1 text-sm text-muted">{s.blurb}</span>
      <span className="mt-3 text-sm font-medium text-brand">{busy === s.key ? "Starting…" : "Process this invoice →"}</span>
    </button>
  );

  return (
    <div className="space-y-8">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          upload(e.dataTransfer.files[0]);
        }}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition ${over ? "border-brand bg-info-wash" : "border-line bg-white"}`}
      >
        <p className="text-lg font-semibold">Drop an invoice PDF here</p>
        <p className="mt-1 text-sm text-muted">Digital or scanned, up to 4 MB and 10 pages. You will see every step as it is read, checked and decided.</p>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => input.current?.click()}
          className="mt-4 rounded-md bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
        >
          {busy === "upload" ? "Uploading…" : "Choose a PDF"}
        </button>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
        <p className="mt-3 text-xs text-muted">This is a demonstration. Use test documents only; uploads are cleared when the demo data is reset.</p>
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-bad">
            {error}
          </p>
        )}
      </div>

      <section>
        <h2 className="text-base font-semibold">Or try a sample invoice</h2>
        <p className="mt-1 text-sm text-muted">Five invoices from the test set. The first is clean; the other four each have a problem a clerk would have to spot.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{demo.map(card)}</div>
        <button type="button" onClick={() => setShowMore((v) => !v)} className="mt-4 text-sm font-medium text-brand hover:underline" aria-expanded={showMore}>
          {showMore ? "Hide" : "Show"} {more.length} more test invoices
        </button>
        {showMore && <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{more.map(card)}</div>}
      </section>
    </div>
  );
}
