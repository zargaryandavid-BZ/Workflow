/**
 * A customer approval that waits for its proof picture ("held"). The contact and
 * wording staff typed are kept on the approval_queued activity entry so the
 * background send uses exactly what was typed, not only the saved customer.
 */
export type HeldApprovalSend = {
  toEmail: string | null;
  toPhone: string | null;
  ccEmails?: string[];
  extraSmsPhones?: string[];
  saveCcToAccount: boolean;
  saveContact: boolean;
  subject: string | null;
  messageBody: string | null;
};

type BuildInput = {
  channel: string;
  notificationId: string;
  siblingNotificationIds?: string[];
  toEmail?: string | null;
  toPhone?: string | null;
  ccEmails?: string[] | null;
  extraSmsPhones?: string[] | null;
  saveCcToAccount?: boolean | null;
  saveContact?: boolean | null;
  subject?: string | null;
  messageBody?: string | null;
};

export function buildHeldApprovalMetadata(
  input: BuildInput
): Record<string, unknown> {
  return {
    channel: input.channel,
    notificationId: input.notificationId,
    notificationIds: [
      input.notificationId,
      ...(input.siblingNotificationIds ?? []),
    ],
    send: {
      toEmail: input.toEmail?.trim() || null,
      toPhone: input.toPhone?.trim() || null,
      ...(input.ccEmails ? { ccEmails: input.ccEmails } : {}),
      ...(input.extraSmsPhones ? { extraSmsPhones: input.extraSmsPhones } : {}),
      saveCcToAccount: Boolean(input.saveCcToAccount),
      saveContact: Boolean(input.saveContact),
      subject: input.subject ?? null,
      messageBody: input.messageBody ?? null,
    },
  };
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function list(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : undefined;
}

/** Null for entries logged before this existed (they carry only the channel). */
export function parseHeldApprovalSend(
  metadata: unknown,
  notificationId: string
): HeldApprovalSend | null {
  if (!metadata || typeof metadata !== "object") return null;
  const meta = metadata as Record<string, unknown>;
  if (!meta.send || typeof meta.send !== "object") return null;
  const send = meta.send as Record<string, unknown>;
  // Subject and wording name one card; its sibling parts use the standard text.
  const isLead = meta.notificationId === notificationId;
  return {
    toEmail: text(send.toEmail),
    toPhone: text(send.toPhone),
    ccEmails: list(send.ccEmails),
    extraSmsPhones: list(send.extraSmsPhones),
    saveCcToAccount: send.saveCcToAccount === true,
    saveContact: send.saveContact === true,
    subject: isLead ? text(send.subject) : null,
    messageBody: isLead ? text(send.messageBody) : null,
  };
}

export function isHeldApprovalLate(
  createdAt: string,
  afterMs: number,
  now = Date.now()
): boolean {
  const at = new Date(createdAt).getTime();
  return Number.isFinite(at) && now - at >= afterMs;
}
