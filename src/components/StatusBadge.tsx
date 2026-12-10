const STYLE: Record<string, { label: string; cls: string; icon: string }> = {
  approved: { label: "Approved", cls: "bg-ok-wash text-ok", icon: "✓" },
  hold: { label: "On hold", cls: "bg-warn-wash text-warn", icon: "‖" },
  rejected: { label: "Rejected", cls: "bg-bad-wash text-bad", icon: "✕" },
  processing: { label: "Processing", cls: "bg-info-wash text-brand", icon: "…" },
  failed: { label: "Failed", cls: "bg-bad-wash text-bad", icon: "!" },
};

export function StatusBadge({ status, owner }: { status: string; owner?: string | null }) {
  const s = STYLE[status] ?? STYLE.processing;
  const who = status === "hold" && owner ? ` · ${owner === "clerk" ? "AP clerk" : owner}` : "";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${s.cls}`}>
      <span aria-hidden="true">{s.icon}</span>
      {s.label}
      {who}
    </span>
  );
}
