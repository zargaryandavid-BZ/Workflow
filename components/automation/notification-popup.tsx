"use client";
import type { PreferredChannel } from "@/lib/types";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MissingInfoPopup } from "@/components/notify/MissingInfoPopup";
import { ApprovalPopup } from "@/components/notify/ApprovalPopup";
import { ReadyToShipPopup } from "@/components/notify/ReadyToShipPopup";
import { postJsonWithTimeout } from "@/lib/fetch-with-timeout";
import type { CustomField, NotificationType, OrderWithRelations } from "@/lib/types";

interface Props {
  order: OrderWithRelations;
  columnId: string;
  columnName: string;
  type: NotificationType;
  tenantName: string;
  customFields: CustomField[];
  fieldValues: Record<string, unknown>;
  smsConfigured: boolean;
  publicAppUrl: boolean;
  groupOrderIds?: string[];
  onClose: () => void;
  onSaved: (message: string) => void;
  /** Reflect a "bring all parts here" group move on the board immediately. */
  onMovedGroup?: () => void;
  /** Saved customer notify default → board updates every card of that customer. */
  onCustomerChannelSaved?: (customerId: string, pref: PreferredChannel) => void;
}

export function NotificationPopup({
  order,
  columnId,
  type,
  tenantName,
  customFields,
  fieldValues,
  smsConfigured,
  publicAppUrl,
  groupOrderIds,
  onClose,
  onSaved,
  onMovedGroup,
  onCustomerChannelSaved,
}: Props) {
  const [dismissing, setDismissing] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  async function dismissWithoutSending() {
    if (dismissing) return;
    setDismissing(true);
    const channel = type === "missing_info" ? "none" : "manual";
    try {
      const { ok } = await postJsonWithTimeout<{ error?: string }>(
        "/api/notifications/send",
        {
          orderId: order.id,
          type,
          channel,
          groupOrderIds,
        }
      );
      if (ok) {
        onSaved(
          type === "missing_info"
            ? "Not sent to the customer"
            : "Saved — manual follow-up"
        );
        return;
      }
    } catch {
      // Fall through and close without persisting.
    }
    setDismissing(false);
    onClose();
  }

  // Portal to body above CardDetailModal (z-[100]) — same pattern as shipping modal.
  if (!mounted) return null;

  const popup =
    type === "missing_info" ? (
      <MissingInfoPopup
        order={order}
        tenantName={tenantName}
        customFields={customFields}
        fieldValues={fieldValues}
        smsConfigured={smsConfigured}
        publicAppUrl={publicAppUrl}
        onClose={dismissWithoutSending}
        dismissing={dismissing}
        onSent={(toastMessage) => onSaved(toastMessage)}
        onCustomerChannelSaved={onCustomerChannelSaved}
      />
    ) : type === "ready_to_ship" ? (
      <ReadyToShipPopup
        order={order}
        columnId={columnId}
        tenantName={tenantName}
        customFields={customFields}
        fieldValues={fieldValues}
        smsConfigured={smsConfigured}
        onClose={onClose}
        dismissing={dismissing}
        onSent={(toastMessage) => onSaved(toastMessage)}
        onMovedGroup={onMovedGroup}
      />
    ) : (
      <ApprovalPopup
        order={order}
        tenantName={tenantName}
        customFields={customFields}
        fieldValues={fieldValues}
        smsConfigured={smsConfigured}
        publicAppUrl={publicAppUrl}
        groupOrderIds={groupOrderIds}
        // Closing without sending no longer saves a silent "Manual" — the
        // board moves the card back (Manual is an explicit choice with a reason).
        onClose={onClose}
        dismissing={dismissing}
        onSent={(toastMessage) => onSaved(toastMessage)}
        onCustomerChannelSaved={onCustomerChannelSaved}
      />
    );

  return createPortal(popup, document.body);
}
