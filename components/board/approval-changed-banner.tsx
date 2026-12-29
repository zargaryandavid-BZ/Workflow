import { AlertTriangle } from "lucide-react";
import type { ApprovalChange } from "@/lib/approval-lock";

/** The card no longer matches what the customer approved. */
export function ApprovalChangedBanner({
  changes,
  onOpenApproval,
}: {
  changes: ApprovalChange[] | undefined;
  /** Shown as a link to the Approval tab; omit when already there. */
  onOpenApproval?: () => void;
}) {
  if (!changes?.length) return null;
  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-medium">Changed after approval. The customer has not approved this.</p>
        <ul className="mt-1 space-y-0.5 text-xs">
          {changes.map((c) => (
            <li key={c.label}>
              {c.label}: approved <b>{c.from}</b>, card now says <b>{c.to}</b>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs">
          Send it for approval again, or change it back.
          {onOpenApproval ? (
            <button
              type="button"
              onClick={onOpenApproval}
              className="ml-1 font-medium underline"
            >
              Open Approval
            </button>
          ) : null}
        </p>
      </div>
    </div>
  );
}
