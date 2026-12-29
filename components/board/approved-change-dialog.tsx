import type { ApprovalChange } from "@/lib/approval-lock";

/** Asked before saving print specs the customer already approved. */
export function ApprovedChangeDialog({
  changes,
  onAnswer,
}: {
  changes: ApprovalChange[];
  onAnswer: (confirmed: boolean) => void;
}) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="approved-change-title"
        className="w-full max-w-md rounded-lg bg-white p-5 text-gray-900 shadow-xl"
      >
        <h2 id="approved-change-title" className="text-base font-semibold">
          The customer already approved this job
        </h2>
        <ul className="mt-3 space-y-1 text-sm">
          {changes.map((c) => (
            <li key={c.label}>
              {c.label}: <b>{c.from}</b> to <b>{c.to}</b>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-gray-600">
          What they approved stays on record. The card will show &ldquo;Changed,
          not approved&rdquo; until they approve again.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => onAnswer(false)}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium"
          >
            Keep what they approved
          </button>
          <button
            type="button"
            onClick={() => onAnswer(true)}
            className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white"
          >
            Change it anyway
          </button>
        </div>
      </div>
    </div>
  );
}
