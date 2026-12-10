// Shown at once when an invoice is opened, while its page loads, in the same
// two-column shape so nothing jumps when the real content arrives.
export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Opening the invoice">
      <div className="skeleton h-4 w-28 rounded" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="skeleton h-[78vh] rounded-lg" />
        <div className="space-y-5">
          <div className="skeleton h-7 w-64 rounded" />
          <div className="skeleton h-28 rounded-lg" />
          <div className="skeleton h-96 rounded-lg" />
        </div>
      </div>
    </div>
  );
}
