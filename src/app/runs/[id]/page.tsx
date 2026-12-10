import Link from "next/link";
import { notFound } from "next/navigation";
import { RunView } from "@/components/RunView";
import { getRunView } from "@/lib/queries";
import { getRole } from "@/lib/role";

export const dynamic = "force-dynamic";

export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, role] = await Promise.all([getRunView(id), getRole()]);
  if (!view) notFound();
  return (
    <div className="space-y-4">
      <Link href="/" className="text-sm font-medium text-brand hover:underline">← Back to inbox</Link>
      {/* Plain JSON so dates reach the browser in one consistent form. */}
      <RunView initial={JSON.parse(JSON.stringify(view))} role={role} />
    </div>
  );
}
