"use client";

import { Fragment, useEffect, useState } from "react";
import {
  trashedFolderMessage,
  type TrashedDriveFolder,
} from "@/lib/drive-trashed-folder";
import { useRouter } from "next/navigation";
import { Mail, MessageSquare, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, formatDateTime } from "@/lib/utils";
import { CustomerLinkRow } from "./customer-link-row";
import { ApprovalChangedBanner } from "./approval-changed-banner";
import { MoveBlockedModal } from "./move-blocked-modal";
import { CustomerReferenceFiles } from "./customer-reference-files";
import {
  isTimeoutError,
  APPROVAL_SEND_TIMEOUT_MS,
  postJsonWithTimeout,
} from "@/lib/fetch-with-timeout";
import { requestOrderMove } from "@/lib/orders/move-order-client";
import type { MissingField } from "@/lib/orders/validate-ready-to-move";
import {
  defaultSendChannels,
  channelFromSelection,
  toggleSendChannelSelection,
  effectivePreferredChannel,
} from "@/lib/preferred-channel";
import { SaveChannelAsDefault } from "@/components/notify/customer-notify-default";
import { NotificationSendLog } from "./notification-send-log";
import { validateSmsRecipient } from "@/lib/sms";
import {
  parseSkuApprovalNote,
  skuApprovalDisplayLines,
} from "@/lib/sku-approval";
import type {
  ApprovalNote,
  BoardColumn,
  Customer,
  PreferredChannel,
} from "@/lib/types";
import {
  latestSentToForNotification,
  sendsForNotification,
  type ActivityLogEntry,
} from "@/lib/activity";
import {
  CompanyContactsPicker,
  useCompanyContacts,
} from "@/components/notify/company-contacts";

interface ApprovalTabProps {
  notes: ApprovalNote[];
  customer: Customer | null;
  orderId: string;
  sourceColumnId: string;
  columns: BoardColumn[];
  contactEmail?: string | null;
  contactPhone?: string | null;
  activity?: ActivityLogEntry[];
  onChanged: (patch?: { column_id?: string }) => void;
  /** Customer default channel was saved from this panel. */
  onCustomerChannelSaved?: (pref: PreferredChannel) => void;
}

function showCustomerLink(note: ApprovalNote) {
  // Show for waiting, approved, and rejected — staff need the same link that was sent.
  return (
    note.channel !== "manual" &&
    note.channel !== "none" &&
    Boolean(note.token?.trim())
  );
}

function channelLabel(channel: ApprovalNote["channel"]) {
  if (channel === "both") return "Email + SMS";
  if (channel === "sms") return "SMS";
  if (channel === "email") return "Email";
  return channel;
}

function sentToLabel(
  note: ApprovalNote,
  customer: Customer | null,
  contactEmail?: string | null,
  contactPhone?: string | null,
  activity?: ActivityLogEntry[]
) {
  // Latest logged send, labeled per channel ("Email a@b.com · SMS +1…") so
  // an Email + SMS send never shows only the phone.
  const latestSend = sendsForNotification(activity ?? [], note.id)[0];
  if (latestSend) return latestSend.line;
  const logged = latestSentToForNotification(activity ?? [], note.id);
  const email = logged?.email ?? contactEmail ?? customer?.email ?? null;
  const phone = logged?.phone ?? contactPhone ?? customer?.phone ?? null;
  if (note.channel === "both") {
    return (
      [email ? `Email ${email}` : null, phone ? `SMS ${phone}` : null]
        .filter(Boolean)
        .join(" · ") || "Email + SMS"
    );
  }
  if (note.channel === "sms") return phone ?? "SMS";
  if (note.channel === "email") return email ?? "Email";
  return "—";
}

function findColumn(columns: BoardColumn[], match: (c: BoardColumn) => boolean) {
  return columns.find(match) ?? null;
}

function canReuseApprovalNote(note: ApprovalNote) {
  return note.status !== "expired";
}

function sendPanelCopy(notes: ApprovalNote[]) {
  const hasSent = notes.some(
    (n) =>
      n.channel === "email" || n.channel === "sms" || n.channel === "both"
  );
  return {
    title: hasSent ? "Resend notification" : "Send approval request",
    sendLabel: hasSent ? "Resend" : "Send",
  };
}

function NotifyRow({
  note,
  orderId,
  customer,
  contactEmail,
  contactPhone,
  onSent,
  onCustomerChannelSaved,
  title = "Resend notification",
  sendLabel = "Resend",
}: {
  note: ApprovalNote | null;
  orderId: string;
  customer: Customer | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  onSent: () => void;
  onCustomerChannelSaved?: (pref: PreferredChannel) => void;
  title?: string;
  sendLabel?: string;
}) {
  const [selected, setSelected] = useState<Array<"email" | "sms">>(() =>
    defaultSendChannels(
      {
        email: contactEmail ?? customer?.email ?? null,
        phone: contactPhone ?? customer?.phone ?? null,
      },
      effectivePreferredChannel(customer)
    )
  );
  const [email, setEmail] = useState(
    contactEmail ?? customer?.email ?? ""
  );
  const [phone, setPhone] = useState(
    contactPhone ?? customer?.phone ?? ""
  );
  const companyContacts = useCompanyContacts({
    customerId: customer?.id,
    primary: {
      id: "primary",
      name: customer?.name ?? "Primary",
      email: email.trim() || null,
      phone: phone.trim() || null,
    },
  });
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEmail(contactEmail ?? customer?.email ?? "");
    setPhone(contactPhone ?? customer?.phone ?? "");
    setSelected(
      defaultSendChannels(
        {
          email: contactEmail ?? customer?.email ?? null,
          phone: contactPhone ?? customer?.phone ?? null,
        },
        effectivePreferredChannel(customer)
      )
    );
  }, [
    contactEmail,
    contactPhone,
    customer?.email,
    customer?.phone,
    customer?.preferred_channel,
  ]);

  function toggleChannel(next: "email" | "sms") {
    // Changes THIS send only. The customer default changes only through
    // "Save … as default" below (was a silent fire-and-forget PATCH).
    setSelected((prev) => toggleSendChannelSelection(prev, next));
    setError(null);
  }

  async function send() {
    const channel = channelFromSelection(selected);
    if (!channel) return;
    setError(null);
    const dest = companyContacts.destinations;
    if (selected.includes("sms")) {
      const smsError = validateSmsRecipient(dest.toPhone ?? "");
      if (smsError) {
        setError(smsError);
        return;
      }
    }
    if (selected.includes("email") && !dest.toEmail) {
      setError("Select a company contact with an email.");
      return;
    }

    // If the typed email/phone differs from the customer's known contact,
    // this might be a one-off test destination (e.g. staff's own number to
    // preview the link) rather than a real correction. Never save silently —
    // ask. Declining still sends, using the typed value for THIS message
    // only; it's never written to the customer record.
    const knownEmail = (contactEmail ?? customer?.email ?? "").trim();
    const knownPhone = (contactPhone ?? customer?.phone ?? "").trim();
    const emailChanged =
      selected.includes("email") &&
      Boolean(knownEmail) &&
      email.trim() !== knownEmail;
    const phoneChanged =
      selected.includes("sms") &&
      Boolean(knownPhone) &&
      phone.trim() !== knownPhone;
    let saveContact = false;
    if (emailChanged || phoneChanged) {
      const changedWhat = [
        emailChanged ? `email (${email.trim()})` : null,
        phoneChanged ? `phone (${phone.trim()})` : null,
      ]
        .filter(Boolean)
        .join(" and ");
      saveContact = window.confirm(
        `This ${changedWhat} is different from what's on file for this customer.\n\nSave it as their primary contact info? This only updates this customer in Workflow — it does not touch the CRM.\n\nChoose Cancel if you're just testing/previewing this send.`
      );
    }

    setSending(true);
    try {
      const reuse = note && canReuseApprovalNote(note);
      const { ok, data } = await postJsonWithTimeout<{
        error?: string;
        warning?: string | null;
      }>(
        reuse
          ? `/api/notifications/${note.id}/send`
          : "/api/notifications/send",
        reuse
          ? {
              channel,
              toEmail: selected.includes("email")
                ? dest.toEmail || undefined
                : undefined,
              toPhone: selected.includes("sms")
                ? dest.toPhone || undefined
                : undefined,
              extraSmsPhones: selected.includes("sms")
                ? dest.extraSmsPhones
                : undefined,
              ccEmails: selected.includes("email") ? dest.ccEmails : undefined,
              saveContact,
            }
          : {
              orderId,
              type: "customer_approval",
              channel,
              toEmail: selected.includes("email")
                ? dest.toEmail || undefined
                : undefined,
              toPhone: selected.includes("sms")
                ? dest.toPhone || undefined
                : undefined,
              extraSmsPhones: selected.includes("sms")
                ? dest.extraSmsPhones
                : undefined,
              ccEmails: selected.includes("email") ? dest.ccEmails : undefined,
              saveContact,
            },
        APPROVAL_SEND_TIMEOUT_MS
      );
      if (!ok) {
        setError(
          data.error ??
            (selected.includes("sms") && !selected.includes("email")
              ? "SMS failed to send. Please check Twilio config."
              : "Email failed. Check Gmail.")
        );
        return;
      }
      if (data.warning) {
        setError(data.warning);
      }
      onSent();
    } catch (err) {
      setError(
        isTimeoutError(err)
          ? "Send is still running on the server. Wait before retrying — the email may already have been sent."
          : selected.includes("sms") && !selected.includes("email")
            ? "SMS failed to send. Please check Twilio config."
            : "Email failed. Check Gmail."
      );
    } finally {
      setSending(false);
    }
  }

  const wantEmail = selected.includes("email");
  const wantSms = selected.includes("sms");
  const hasSelection = wantEmail || wantSms;

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-slate-700">{title}</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => toggleChannel("email")}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium",
            wantEmail
              ? "border-blue-500 bg-blue-50 text-blue-700"
              : "border-slate-200 text-slate-600 hover:bg-slate-50"
          )}
        >
          <Mail className="h-4 w-4" />
          Email
        </button>
        <button
          type="button"
          onClick={() => toggleChannel("sms")}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium",
            wantSms
              ? "border-blue-500 bg-blue-50 text-blue-700"
              : "border-slate-200 text-slate-600 hover:bg-slate-50"
          )}
        >
          <MessageSquare className="h-4 w-4" />
          SMS
        </button>
        {wantEmail ? (
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="customer@example.com"
            className="h-9 min-w-0 flex-1"
          />
        ) : null}
        {wantSms ? (
          <Input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+1 555 123 4567"
            className="h-9 min-w-0 flex-1"
          />
        ) : null}
        {hasSelection ? (
          <Button
            type="button"
            size="sm"
            disabled={sending}
            onClick={send}
            className="shrink-0"
          >
            {sending ? "Sending…" : sendLabel}
          </Button>
        ) : null}
      </div>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
      <SaveChannelAsDefault
        contact={{
          email: contactEmail ?? customer?.email,
          phone: contactPhone ?? customer?.phone,
        }}
        customerId={customer?.id}
        customerName={customer?.name}
        saved={customer?.preferred_channel}
        selected={selected}
        onSaved={onCustomerChannelSaved}
      />
      <CompanyContactsPicker
        companyName={customer?.company ?? customer?.name}
        customerId={customer?.id}
        contacts={companyContacts}
        compact
      />
    </div>
  );
}

function MoveButton({
  orderId,
  columnId,
  sourceColumnId,
  columns,
  label,
  onMoved,
}: {
  orderId: string;
  columnId: string;
  sourceColumnId: string;
  columns: BoardColumn[];
  label: string;
  onMoved: (toColumnId: string) => void;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [moveBlockedFields, setMoveBlockedFields] = useState<
    MissingField[] | null
  >(null);

  async function move() {
    setLoading(true);
    const result = await requestOrderMove(
      {
        orderId,
        toColumnId: columnId,
        position: Date.now(),
        bypassDropRoles: true,
      },
      { fromColumnId: sourceColumnId, columns }
    );
    setLoading(false);
    if (result.ok) {
      onMoved(columnId);
      router.refresh();
      return;
    }
    if (result.missingFields?.length) {
      setMoveBlockedFields(result.missingFields);
    }
  }

  return (
    <>
      <Button type="button" size="sm" disabled={loading} onClick={move}>
        {loading ? "Moving…" : label}
      </Button>
      {moveBlockedFields ? (
        <MoveBlockedModal
          missingFields={moveBlockedFields}
          onOpenCard={() => setMoveBlockedFields(null)}
          onClose={() => setMoveBlockedFields(null)}
        />
      ) : null}
    </>
  );
}

export function ApprovalTab({
  notes,
  customer,
  orderId,
  sourceColumnId,
  columns,
  contactEmail,
  contactPhone,
  activity = [],
  onChanged,
  onCustomerChannelSaved,
}: ApprovalTabProps) {
  const [manualLoading, setManualLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A held approval (waiting for the proof) whose Drive folder is in the Trash
  // will never send: Workflow can't see trashed files. Ask Drive and say so.
  const heldNoteId =
    notes.find(
      (n) =>
        n.status === "pending" &&
        (n.channel === "email" || n.channel === "sms" || n.channel === "both")
    )?.id ?? null;
  const [trashedFolder, setTrashedFolder] = useState<TrashedDriveFolder | null>(
    null
  );
  useEffect(() => {
    setTrashedFolder(null);
    if (!heldNoteId) return;
    let cancelled = false;
    fetch(`/api/orders/${orderId}/drive-trash`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { trashed?: TrashedDriveFolder | null } | null) => {
        if (!cancelled) setTrashedFolder(json?.trashed ?? null);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [orderId, heldNoteId]);

  if (notes.length === 0) {
    const copy = sendPanelCopy(notes);
    return (
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          No approval request has been logged yet. Send Email or SMS here.
        </p>
        <NotifyRow
          note={null}
          orderId={orderId}
          customer={customer}
          contactEmail={contactEmail}
          contactPhone={contactPhone}
          onSent={onChanged}
          onCustomerChannelSaved={onCustomerChannelSaved}
          title={copy.title}
          sendLabel={copy.sendLabel}
        />
      </div>
    );
  }

  const latest = notes[0];
  const reusableNote = notes.find(canReuseApprovalNote) ?? null;
  const sendCopy = sendPanelCopy(notes);
  const decisions = notes
    .filter(
      (n) =>
        n.status === "responded" &&
        (n.customer_response === "approved" ||
          n.customer_response === "changes_requested")
    )
    .sort(
      (a, b) =>
        new Date(b.responded_at ?? b.created_at).getTime() -
        new Date(a.responded_at ?? a.created_at).getTime()
    );
  const latestDecision = decisions[0];
  // A decision closes every approval request that existed at that moment.
  // A request created after the decision starts a new approval round.
  const statusNote =
    latestDecision &&
    new Date(latestDecision.responded_at ?? latestDecision.created_at).getTime() >=
      new Date(latest.created_at).getTime()
      ? latestDecision
      : latest;
  const history = [...notes].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  const productionColumn = findColumn(columns, (c) => c.kind === "done");
  const returningColumn = findColumn(
    columns,
    (c) => c.kind === "exception" && c.name.toLowerCase().includes("returning")
  );

  async function markManualApproved() {
    setError(null);
    setManualLoading(true);
    try {
      const res = await fetch(
        `/api/notifications/${latest.id}/manual-approve`,
        { method: "POST" }
      );
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? "Failed to mark as approved");
        return;
      }
      onChanged();
    } finally {
      setManualLoading(false);
    }
  }

  function renderLatestActions() {
    const sendRow = (
      <NotifyRow
        note={reusableNote}
        orderId={orderId}
        customer={customer}
        contactEmail={contactEmail}
        contactPhone={contactPhone}
        onSent={onChanged}
        onCustomerChannelSaved={onCustomerChannelSaved}
        title={sendCopy.title}
        sendLabel={sendCopy.sendLabel}
      />
    );

    if (
      statusNote.status === "responded" &&
      statusNote.customer_response === "approved"
    ) {
      return (
        <div className="space-y-3">
          {sendRow}
          {productionColumn ? (
            <MoveButton
              orderId={orderId}
              columnId={productionColumn.id}
              sourceColumnId={sourceColumnId}
              columns={columns}
              label="Move to production →"
              onMoved={(toColumnId) => onChanged({ column_id: toColumnId })}
            />
          ) : null}
        </div>
      );
    }

    if (
      statusNote.status === "responded" &&
      statusNote.customer_response === "changes_requested"
    ) {
      return (
        <div className="space-y-3">
          {sendRow}
          {returningColumn ? (
            <MoveButton
              orderId={orderId}
              columnId={returningColumn.id}
              sourceColumnId={sourceColumnId}
              columns={columns}
              label="Move to Returning Tickets"
              onMoved={(toColumnId) => onChanged({ column_id: toColumnId })}
            />
          ) : null}
        </div>
      );
    }

    if (
      statusNote.channel === "manual" &&
      statusNote.status !== "responded"
    ) {
      return (
        <div className="space-y-3">
          {sendRow}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={manualLoading}
            onClick={markManualApproved}
          >
            {manualLoading ? "Saving…" : "Mark as approved manually"}
          </Button>
          {error ? <p className="text-xs text-red-600">{error}</p> : null}
        </div>
      );
    }

    return sendRow;
  }

  function entryStatus(note: ApprovalNote) {
    if (note.status === "responded") {
      if (note.customer_response === "approved") {
        return {
          label: "✅ Approved",
          className: "text-emerald-600",
          time: note.responded_at,
        };
      }
      return {
        label: "❌ Rejected",
        className: "text-red-600",
        time: note.responded_at,
      };
    }
    if (note.channel === "manual") {
      return {
        label: "👤 Manual follow-up",
        className: "text-slate-600",
        time: null,
      };
    }
    const closingDecision = decisions.find(
      (decision) =>
        decision.id !== note.id &&
        new Date(decision.responded_at ?? decision.created_at).getTime() >=
          new Date(note.created_at).getTime()
    );
    if (closingDecision) {
      return closingDecision.customer_response === "approved"
        ? {
            label: "✅ Closed · Customer approved",
            className: "text-emerald-600",
            time: closingDecision.responded_at,
          }
        : {
            label: "❌ Closed · Changes requested",
            className: "text-red-600",
            time: closingDecision.responded_at,
          };
    }
    if (note.status === "expired") {
      return {
        label: `📤 Sent via ${channelLabel(note.channel)}`,
        className: "text-slate-500",
        time: note.created_at,
      };
    }
    // Held until the proof picture is ready — the customer has NOT got it yet.
    if (
      note.status === "pending" &&
      (note.channel === "email" ||
        note.channel === "sms" ||
        note.channel === "both")
    ) {
      if (trashedFolder) {
        return {
          label: `🗑 Not sent · Drive folder is in the Trash · ${channelLabel(note.channel)}`,
          className: "text-red-600",
          time: note.created_at,
        };
      }
      return {
        label: `🕒 Not sent yet · waiting for the proof · ${channelLabel(note.channel)}`,
        className: "text-red-600",
        time: note.created_at,
      };
    }
    if (note.status === "sent" || note.status === "pending") {
      return {
        label: `⏳ Waiting · ${channelLabel(note.channel)}`,
        className: "text-amber-600",
        time: note.created_at,
      };
    }
    return {
      label: note.status,
      className: "text-slate-500",
      time: null,
    };
  }

  return (
    <div className="space-y-5">
      <ApprovalChangedBanner
        changes={
          notes.find((n) => n.changed_since_approval?.length)
            ?.changed_since_approval
        }
      />
      {trashedFolder ? (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          {trashedFolderMessage(trashedFolder, (iso) => formatDateTime(iso))}
        </div>
      ) : null}
      {renderLatestActions()}

      {history.length > 0 ? (
        <div>
          <p className="mb-3 text-sm font-semibold text-slate-700">
            Communication history
          </p>
          <div className="space-y-3">
            {[...history].reverse().map((note) => {
              const status = entryStatus(note);
              const isLatest = note.id === latest.id;
              const hasCustomerReply = note.status === "responded";
              return (
                <div
                  key={note.id}
                  className={cn(
                    "rounded-lg border p-4 text-sm",
                    isLatest
                      ? "border-amber-200 bg-amber-50/40"
                      : "border-slate-200"
                  )}
                >
                  {/* Our Sent */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Our Sent
                        {isLatest ? " · Latest" : ""}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {formatDateTime(note.created_at)}
                        {note.creator_name ? ` · ${note.creator_name}` : ""}
                        {note.channel !== "manual" && note.channel !== "none"
                          ? ` · via ${channelLabel(note.channel)}`
                          : ""}
                      </p>
                    </div>
                    <span className={cn("text-sm font-medium", status.className)}>
                      {status.label}
                    </span>
                  </div>

                  {note.approval_files && note.approval_files.length > 0 ? (
                    <div className="mt-2">
                      <p className="text-[11px] font-medium text-slate-400">
                        Files sent this round
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {note.approval_files.map((f, i) => (
                          <a
                            key={i}
                            href={`/api/orders/${orderId}/approval-files/${note.id}/${i}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-50"
                            title={`Exact file the customer saw for this approval: ${f.file_name}`}
                          >
                            <Paperclip className="h-3 w-3 shrink-0" />
                            <span className="max-w-[160px] truncate">
                              {f.file_name}
                            </span>
                          </a>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {note.staff_note ? (
                    <p className="mt-3 whitespace-pre-wrap text-slate-700">
                      {note.staff_note}
                    </p>
                  ) : note.channel === "manual" ? (
                    <p className="mt-3 text-slate-500">
                      Manual follow-up — no message sent.
                    </p>
                  ) : null}

                  {note.channel !== "manual" && note.channel !== "none" ? (
                    <p className="mt-3 text-sm text-slate-600">
                      <span className="font-medium text-slate-700">To: </span>
                      {sentToLabel(
                        note,
                        customer,
                        contactEmail,
                        contactPhone,
                        activity
                      )}
                    </p>
                  ) : null}

                  {note.channel !== "manual" && note.channel !== "none" ? (
                    <NotificationSendLog
                      activity={activity}
                      notificationId={note.id}
                    />
                  ) : null}

                  {showCustomerLink(note) ? (
                    <div className="mt-3">
                      <CustomerLinkRow token={note.token} orderId={orderId} />
                    </div>
                  ) : null}

                  {/* Customer Response */}
                  {hasCustomerReply ? (
                    <div className="mt-4 border-t border-slate-200/80 pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Customer Response
                        {note.responded_at
                          ? ` · ${formatDateTime(note.responded_at)}`
                          : ""}
                      </p>
                      {(() => {
                        const parsed = parseSkuApprovalNote(note.customer_note);
                        const displayLines = skuApprovalDisplayLines(parsed);
                        if (!displayLines.length && !parsed.comment) {
                          return (
                            <p className="mt-2 text-slate-500">
                              No note from customer.
                            </p>
                          );
                        }
                        return (
                          <div className="mt-2 space-y-2">
                            {displayLines.length > 0 ? (
                              <ul className="space-y-1">
                                {displayLines.map((entry) => (
                                  <li
                                    key={entry.key}
                                    className="flex items-center justify-between gap-2 rounded-md bg-white/80 px-3 py-1.5 text-sm"
                                  >
                                    <span className="min-w-0 truncate text-slate-700">
                                      {entry.label}
                                    </span>
                                    <span
                                      className={cn(
                                        "shrink-0 text-xs font-semibold",
                                        entry.decision === "approved"
                                          ? "text-emerald-700"
                                          : "text-red-700"
                                      )}
                                    >
                                      {entry.decision === "approved"
                                        ? "Approved"
                                        : "Not approved"}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                            {parsed.comment ? (
                              <blockquote className="rounded-md bg-white/80 px-3 py-2 text-slate-700">
                                &ldquo;{parsed.comment}&rdquo;
                              </blockquote>
                            ) : null}
                          </div>
                        );
                      })()}
                      {note.approval_lock?.rows?.length ? (
                        <details className="mt-3 rounded-md bg-white/80 px-3 py-2">
                          <summary className="cursor-pointer text-xs font-medium text-slate-600">
                            {note.customer_response === "approved"
                              ? "What they approved"
                              : "What they reviewed"}
                          </summary>
                          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                            {note.approval_lock.rows.map((row, i) => (
                              <Fragment key={i}>
                                <dt className="text-slate-500">{row.label}</dt>
                                <dd className="text-slate-800">{row.value}</dd>
                              </Fragment>
                            ))}
                          </dl>
                        </details>
                      ) : null}
                      <CustomerReferenceFiles
                        files={note.reference_files}
                        className="mt-3"
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
