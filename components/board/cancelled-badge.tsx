import { isCancelledOrderSpecs } from "@/lib/order-cancelled";

/**
 * Red "Cancelled" chip for orders cancelled at the source (website, portal or
 * CRM). Reads specs.crm_cancelled_at only — display-only, never writes.
 * Hayk 2026-12-09: cancelled cards must be clearly marked in every board view.
 */
export function CancelledBadge({
  specs,
  className = "",
}: {
  specs: unknown;
  className?: string;
}) {
  if (!isCancelledOrderSpecs(specs)) return null;
  return (
    <span
      className={`shrink-0 rounded bg-red-600 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-white ${className}`}
      title="Order was cancelled (website, portal or CRM)"
    >
      Cancelled
    </span>
  );
}
