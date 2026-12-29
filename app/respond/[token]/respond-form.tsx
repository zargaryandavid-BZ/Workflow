"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  CloudUpload,
  FileText,
  ImagePlus,
  Paperclip,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";
import { ProofLayerLegend } from "@/components/respond/proof-layer-legend";
import {
  RESPOND_ACCEPT,
  RESPOND_MAX_BYTES,
  formatFileSize,
  type OrderMetaChip,
  type UploadSlot,
} from "@/lib/respond-page";
import {
  RESPOND_REVIEW_FOOTER_ID,
  RESPOND_REVIEW_SUBMIT_ID,
  SkuDecisionProvider,
} from "@/components/respond/sku-decision-context";
import {
  approvalImageSlotCount,
  approvalSlotAssetId,
  formatSkuApprovalNote,
  imageDecisionKey,
  overallApprovalResponse,
  rollupSkuDecisionFromImages,
  type SkuApprovalDecision,
  type SkuApprovalEntry,
  type SkuImageApprovalEntry,
} from "@/lib/sku-approval";
import type { SkuItem } from "@/lib/skus";
import {
  REFERENCE_ACCEPT,
  REFERENCE_MAX_BYTES,
  REFERENCE_MAX_FILES,
  REFERENCE_TYPES_LABEL,
  isAllowedReferenceFile,
  isPreviewableReferenceImage,
} from "@/lib/customer-references";
import type { CustomerResponse, NotificationType } from "@/lib/types";
import {
  imagesBySkuId,
  type RespondOrderAsset,
  type RespondSkuImage,
} from "@/lib/respond-order";

interface Props {
  token: string;
  type: NotificationType;
  productLabel?: string;
  orderNumber?: string;
  /** This part's line-item title, shown as the heading + upload label. */
  itemTitle?: string;
  /** Titled per-SKU upload targets. Each maps its file to a specific SKU. */
  uploadSlots?: UploadSlot[];
  staffNote?: string | null;
  metaChips?: OrderMetaChip[];
  tenantName?: string;
  orderReview?: React.ReactNode;
  /** SKUs on this proof — customer marks approve/reject per SKU. */
  approvalSkus?: SkuItem[];
  /** Assets with sku_key — used for per-image decisions when a SKU has 2+ images. */
  approvalAssets?: RespondOrderAsset[];
  /** Gallery images keyed by sku id. */
  approvalSkuGallery?: Record<string, RespondSkuImage[]>;
  /** 1-based PDF page lock per SKU (shared file: SKU 1 → page 1). */
  approvalPdfPageBySku?: Record<string, number>;
  /** Key of the specs + proof shown here, checked when they approve. */
  approvalSeen?: string;
  /** Fired after a successful customer_approval decision (group portal nav). */
  onDecided?: (decision: "approved" | "rejected") => void;
}

async function readJson(res: Response): Promise<{ error?: string } & Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as { error?: string } & Record<string, unknown>;
  } catch {
    if (res.status === 413) {
      return { error: "File is too large to upload through this link." };
    }
    return { error: "Upload failed. Please try again." };
  }
}

/**
 * Signed-URL upload of one file on this link (same flow for missing-info
 * replies and proof-rejection references). Throws a customer-facing message.
 */
async function uploadNotificationFile(
  token: string,
  file: File,
  skuKey: string | null
): Promise<void> {
  const signRes = await fetch("/api/notifications/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token,
      fileName: file.name,
      size: file.size,
      mimeType: file.type || null,
      skuKey: skuKey || undefined,
    }),
  });
  const signJson = (await readJson(signRes)) as {
    error?: string;
    signedUrl?: string;
    path?: string;
    token?: string;
  };
  if (!signRes.ok || !signJson.signedUrl || !signJson.path) {
    throw new Error(signJson.error ?? `Failed to upload ${file.name}`);
  }
  const putHeaders: Record<string, string> = {
    "Content-Type": file.type || "application/octet-stream",
    "x-upsert": "false",
  };
  if (signJson.token) {
    putHeaders.Authorization = `Bearer ${signJson.token}`;
  }
  const putRes = await fetch(signJson.signedUrl, {
    method: "PUT",
    headers: putHeaders,
    body: file,
  });
  if (!putRes.ok) {
    throw new Error(
      `${file.name} could not be uploaded. Try a smaller file or another format.`
    );
  }
  const completeRes = await fetch("/api/notifications/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "complete",
      token,
      path: signJson.path,
      fileName: file.name,
      size: file.size,
      mimeType: file.type || null,
      skuKey: skuKey || undefined,
    }),
  });
  const completeJson = (await readJson(completeRes)) as { error?: string };
  if (!completeRes.ok) {
    throw new Error(completeJson.error ?? `Failed to upload ${file.name}`);
  }
}

/** Key for whole-proof references (single approve / not-approve buttons). */
const REFERENCE_ALL = "__all__";

/** Local thumbnail for a picked reference file (object URL, revoked on unmount). */
function ReferenceThumb({ file }: { file: File }) {
  const previewable = isPreviewableReferenceImage(file.name, file.type);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!previewable) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file, previewable]);

  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={file.name} className="h-full w-full object-cover" />;
  }
  return file.name.toLowerCase().endsWith(".pdf") ? (
    <FileText className="h-7 w-7 text-red-500" />
  ) : (
    <ImagePlus className="h-7 w-7 text-slate-400" />
  );
}

/**
 * Optional reference images/PDFs for a "not approved" response: drag & drop
 * on desktop, tap to pick (camera / photos) on phones, thumbnails, remove.
 */
function ReferenceDropzone({
  label,
  hint,
  files,
  disabled,
  onAdd,
  onRemove,
}: {
  label: string;
  hint?: string;
  files: File[];
  disabled: boolean;
  onAdd: (list: FileList | null) => void;
  onRemove: (index: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  return (
    <div>
      <Label className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </Label>
      {hint ? <p className="mb-2 text-xs text-slate-500">{hint}</p> : null}
      <input
        ref={inputRef}
        type="file"
        accept={REFERENCE_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          onAdd(e.target.files);
          if (inputRef.current) inputRef.current.value = "";
        }}
      />

      {files.length > 0 ? (
        <ul className="mb-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
          {files.map((file, index) => (
            <li
              key={`${file.name}-${file.size}-${index}`}
              className="relative overflow-hidden rounded-md border border-slate-200 bg-white"
            >
              <div className="flex aspect-square w-full items-center justify-center bg-slate-50">
                <ReferenceThumb file={file} />
              </div>
              <p
                className="truncate px-1.5 py-1 text-[11px] text-slate-600"
                title={file.name}
              >
                {file.name}
              </p>
              <button
                type="button"
                onClick={() => onRemove(index)}
                disabled={disabled}
                className="absolute right-1 top-1 rounded-full bg-white/90 p-1 text-slate-600 shadow hover:bg-white hover:text-red-600 disabled:opacity-50"
                aria-label={`Remove ${file.name}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          onAdd(e.dataTransfer.files);
        }}
        disabled={disabled}
        className={`flex min-h-[48px] w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2.5 text-left text-sm transition-colors disabled:opacity-60 ${
          dragOver
            ? "border-[#1d4ed8] bg-[#f0f9ff] text-[#1d4ed8]"
            : "border-slate-300 bg-slate-50 text-slate-500 hover:border-[#1d4ed8] hover:bg-[#f0f9ff]"
        }`}
      >
        <ImagePlus className="h-4 w-4 shrink-0" />
        <span className="min-w-0">
          <span className="block text-slate-600">
            {files.length > 0
              ? "Add more reference files"
              : "Tap to add photos or files, or drag & drop"}
          </span>
          <span className="text-xs text-slate-400">
            {REFERENCE_TYPES_LABEL} · Max 50MB each
          </span>
        </span>
      </button>
    </div>
  );
}

/** A single titled upload control (its own file input + drag state). */
function UploadDropzone({
  label,
  files,
  disabled,
  onAdd,
  onRemove,
}: {
  label: string;
  files: File[];
  disabled: boolean;
  onAdd: (list: FileList | null) => void;
  onRemove: (index: number) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);

  return (
    <div>
      <Label className="mb-1.5 block text-sm font-medium text-slate-700">
        {label}
      </Label>
      <input
        ref={inputRef}
        type="file"
        accept={RESPOND_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          onAdd(e.target.files);
          if (inputRef.current) inputRef.current.value = "";
        }}
      />

      {files.length > 0 ? (
        <ul className="mb-2 space-y-1.5">
          {files.map((file, index) => (
            <li
              key={`${file.name}-${index}`}
              className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-700"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <span className="truncate">{file.name}</span>
                <span className="shrink-0 text-xs text-slate-400">
                  {formatFileSize(file.size)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => onRemove(index)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600"
                aria-label={`Remove ${file.name}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          onAdd(e.dataTransfer.files);
        }}
        disabled={disabled}
        className={`flex w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2.5 text-left text-sm transition-colors disabled:opacity-60 ${
          dragOver
            ? "border-[#1d4ed8] bg-[#f0f9ff] text-[#1d4ed8]"
            : "border-slate-300 bg-slate-50 text-slate-500 hover:border-[#1d4ed8] hover:bg-[#f0f9ff]"
        }`}
      >
        <CloudUpload className="h-4 w-4 shrink-0" />
        <span className="min-w-0">
          <span className="block text-slate-600">
            {files.length > 0
              ? "Add another file"
              : "Drag & drop or click to upload"}
          </span>
          <span className="text-xs text-slate-400">
            PDF, AI, EPS, PNG, JPG · Max 50MB
          </span>
        </span>
      </button>
    </div>
  );
}

export function RespondForm({
  token,
  type,
  productLabel,
  orderNumber,
  itemTitle,
  uploadSlots,
  staffNote,
  metaChips = [],
  tenantName,
  orderReview,
  approvalSkus = [],
  approvalAssets = [],
  approvalSkuGallery = {},
  approvalPdfPageBySku = {},
  approvalSeen,
  onDecided,
}: Props) {
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [doneKind, setDoneKind] = useState<
    "approved" | "rejected" | "info" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [filesBySlot, setFilesBySlot] = useState<Record<number, File[]>>({});
  /** Proof-rejection reference files, keyed by SKU id (or REFERENCE_ALL). */
  const [refFiles, setRefFiles] = useState<Record<string, File[]>>({});
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [sentReferenceCount, setSentReferenceCount] = useState(0);
  /** Files already uploaded — a retry after a failed submit won't duplicate. */
  const uploadedRefs = useRef<WeakSet<File>>(new WeakSet());
  const [skuChoices, setSkuChoices] = useState<
    Record<string, SkuApprovalDecision | undefined>
  >({});
  const [imageChoices, setImageChoices] = useState<
    Record<string, SkuApprovalDecision | undefined>
  >({});
  const [pdfPageCountBySku, setPdfPageCountBySku] = useState<
    Record<string, number>
  >({});
  const [submittedSkuEntries, setSubmittedSkuEntries] = useState<
    SkuApprovalEntry[]
  >([]);
  const [submittedImageEntries, setSubmittedImageEntries] = useState<
    SkuImageApprovalEntry[]
  >([]);

  const skuImages = useMemo(
    () => imagesBySkuId(approvalSkus, approvalAssets, approvalSkuGallery),
    [approvalSkus, approvalAssets, approvalSkuGallery]
  );

  const skuRollup = useMemo(() => {
    const rollup: Record<string, SkuApprovalDecision | undefined> = {
      ...skuChoices,
    };
    for (const sku of approvalSkus) {
      const imgs = skuImages[sku.id] ?? [];
      const slotCount = approvalImageSlotCount(
        imgs.length,
        pdfPageCountBySku[sku.id] ?? 0,
        approvalPdfPageBySku[sku.id]
      );
      if (slotCount < 2) continue;
      rollup[sku.id] = rollupSkuDecisionFromImages(
        Array.from({ length: slotCount }, (_, imgIdx) =>
          imageChoices[
            imageDecisionKey(
              sku.id,
              approvalSlotAssetId(
                imgIdx + 1,
                imgs,
                approvalPdfPageBySku[sku.id] != null
                  ? 0
                  : pdfPageCountBySku[sku.id] ?? 0
              )
            )
          ]
        )
      );
    }
    return rollup;
  }, [
    skuChoices,
    imageChoices,
    approvalSkus,
    skuImages,
    pdfPageCountBySku,
    approvalPdfPageBySku,
  ]);

  const perSkuApproval =
    type === "customer_approval" && approvalSkus.length > 0;

  function skuEntriesFromChoices(): {
    skuEntries: SkuApprovalEntry[];
    imageEntries: SkuImageApprovalEntry[];
  } | null {
    const skuEntries: SkuApprovalEntry[] = [];
    const imageEntries: SkuImageApprovalEntry[] = [];
    for (let i = 0; i < approvalSkus.length; i += 1) {
      const sku = approvalSkus[i];
      const imgs = skuImages[sku.id] ?? [];
      const slotCount = approvalImageSlotCount(
        imgs.length,
        pdfPageCountBySku[sku.id] ?? 0,
        approvalPdfPageBySku[sku.id]
      );
      if (slotCount >= 2) {
        for (let imgIdx = 0; imgIdx < slotCount; imgIdx += 1) {
          const assetId = approvalSlotAssetId(
            imgIdx + 1,
            imgs,
            approvalPdfPageBySku[sku.id] != null
              ? 0
              : pdfPageCountBySku[sku.id] ?? 0
          );
          const decision = imageChoices[imageDecisionKey(sku.id, assetId)];
          if (!decision) return null;
          imageEntries.push({
            skuId: sku.id,
            skuIndex: i + 1,
            skuName: sku.name.trim(),
            assetId,
            imageIndex: imgIdx + 1,
            decision,
          });
        }
        continue;
      }
      const decision = skuChoices[sku.id];
      if (!decision) return null;
      skuEntries.push({
        skuId: sku.id,
        index: i + 1,
        name: sku.name.trim(),
        decision,
      });
    }
    return { skuEntries, imageEntries };
  }

  // Titled upload targets. Legacy links (no slots) fall back to one item slot.
  const itemHeading = itemTitle?.trim() || productLabel || "Your order";
  const slots: UploadSlot[] =
    uploadSlots && uploadSlots.length > 0
      ? uploadSlots
      : [{ skuKey: null, label: itemHeading }];
  const multiSlot = slots.length > 1;

  const anyFiles = Object.values(filesBySlot).some((f) => f.length > 0);
  const canSend = note.trim().length > 0 || anyFiles;

  function addFiles(slotIndex: number, list: FileList | null) {
    if (!list || list.length === 0) return;
    setError(null);
    const next: File[] = [];
    for (const file of Array.from(list)) {
      if (file.size > RESPOND_MAX_BYTES) {
        setError(`${file.name} is larger than 50MB.`);
        continue;
      }
      next.push(file);
    }
    if (next.length > 0) {
      setFilesBySlot((prev) => ({
        ...prev,
        [slotIndex]: [...(prev[slotIndex] ?? []), ...next],
      }));
    }
  }

  function removeFile(slotIndex: number, index: number) {
    setFilesBySlot((prev) => ({
      ...prev,
      [slotIndex]: (prev[slotIndex] ?? []).filter((_, i) => i !== index),
    }));
  }

  function addReferenceFiles(key: string, list: FileList | null) {
    if (!list || list.length === 0) return;
    setError(null);
    const total = Object.values(refFiles).reduce((n, f) => n + f.length, 0);
    let room = REFERENCE_MAX_FILES - total;
    const next: File[] = [];
    for (const file of Array.from(list)) {
      if (!isAllowedReferenceFile(file.name)) {
        setError(`${file.name}: please attach images or PDFs only.`);
        continue;
      }
      if (file.size > REFERENCE_MAX_BYTES) {
        setError(`${file.name} is larger than 50MB.`);
        continue;
      }
      if (room <= 0) {
        setError(`You can attach up to ${REFERENCE_MAX_FILES} reference files.`);
        break;
      }
      room -= 1;
      next.push(file);
    }
    if (next.length > 0) {
      setRefFiles((prev) => ({
        ...prev,
        [key]: [...(prev[key] ?? []), ...next],
      }));
    }
  }

  function removeReferenceFile(key: string, index: number) {
    setRefFiles((prev) => ({
      ...prev,
      [key]: (prev[key] ?? []).filter((_, i) => i !== index),
    }));
  }

  /** Reference uploads for the current decision (rejected SKUs only). */
  function referenceUploadsFor(
    rejectedSkuIds: string[] | null
  ): { file: File; skuKey: string | null }[] {
    if (rejectedSkuIds === null) {
      return (refFiles[REFERENCE_ALL] ?? []).map((file) => ({
        file,
        skuKey: null,
      }));
    }
    return rejectedSkuIds.flatMap((skuId) =>
      (refFiles[skuId] ?? []).map((file) => ({ file, skuKey: skuId }))
    );
  }

  async function respond(
    response: CustomerResponse,
    noteOverride?: string,
    referenceUploads: { file: File; skuKey: string | null }[] = []
  ) {
    if (type === "missing_info" && response === "info_submitted" && !canSend) {
      setError("Please attach a file or leave a comment before sending.");
      return;
    }

    setError(null);
    setLoading(true);

    try {
      for (let slotIndex = 0; slotIndex < slots.length; slotIndex += 1) {
        const files = filesBySlot[slotIndex] ?? [];
        const { skuKey } = slots[slotIndex];
        const slotToken = slots[slotIndex].token || token;
        for (const file of files) {
          await uploadNotificationFile(slotToken, file, skuKey || null);
        }
      }

      // Proof not approved: optional reference images/PDFs for this response.
      if (response === "changes_requested" && referenceUploads.length > 0) {
        const pending = referenceUploads.filter(
          (u) => !uploadedRefs.current.has(u.file)
        );
        for (let i = 0; i < pending.length; i += 1) {
          setUploadStatus(
            `Uploading reference ${i + 1} of ${pending.length}…`
          );
          const { file, skuKey } = pending[i]!;
          await uploadNotificationFile(token, file, skuKey);
          uploadedRefs.current.add(file);
        }
        setUploadStatus(null);
      }

      const res = await fetch("/api/notifications/respond", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          response,
          note: (noteOverride ?? note).trim() || undefined,
          seen: type === "customer_approval" ? approvalSeen : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Something went wrong");
      }
      // Same reply for the other parts this page collected files for.
      if (type === "missing_info") {
        const siblingTokens = Array.from(
          new Set(
            slots
              .map((slot) => slot.token)
              .filter((t): t is string => Boolean(t) && t !== token)
          )
        );
        for (const siblingToken of siblingTokens) {
          const siblingRes = await fetch("/api/notifications/respond", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              token: siblingToken,
              response,
              note: (noteOverride ?? note).trim() || undefined,
            }),
          });
          if (!siblingRes.ok) {
            console.error("[respond] sibling part reply failed", siblingRes.status);
          }
        }
      }
      setDone(true);
      if (response === "changes_requested") {
        setSentReferenceCount(referenceUploads.length);
      }
      if (type === "customer_approval") {
        const kind = response === "approved" ? "approved" : "rejected";
        setDoneKind(kind);
        onDecided?.(kind);
      } else {
        setDoneKind("info");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setUploadStatus(null);
      setLoading(false);
    }
  }

  function submitPerSku() {
    const built = skuEntriesFromChoices();
    if (!built) {
      setError("Please check Approve or Not approved for each SKU and image.");
      return;
    }
    const overall = overallApprovalResponse([
      ...built.skuEntries,
      ...built.imageEntries,
    ]);
    if (overall === "changes_requested" && !note.trim()) {
      setError("Please tell us why the proof was not approved.");
      return;
    }
    setSubmittedSkuEntries(built.skuEntries);
    setSubmittedImageEntries(built.imageEntries);
    const rejectedSkuIds = approvalSkus
      .map((sku) => sku.id)
      .filter((id) => skuRollup[id] === "rejected");
    respond(
      overall,
      formatSkuApprovalNote(built.skuEntries, built.imageEntries, note),
      overall === "changes_requested" ? referenceUploadsFor(rejectedSkuIds) : []
    );
  }

  if (done) {
    const approvalDone =
      type === "customer_approval" && doneKind === "approved";
    const rejectionDone =
      type === "customer_approval" && doneKind === "rejected";
    const mixedDecisions = [
      ...submittedSkuEntries,
      ...submittedImageEntries,
    ];
    const mixed =
      mixedDecisions.length > 0 &&
      mixedDecisions.some((e) => e.decision === "approved") &&
      mixedDecisions.some((e) => e.decision === "rejected");
    const resultLines = formatSkuApprovalNote(
      submittedSkuEntries,
      submittedImageEntries,
      ""
    )
      .split("\n")
      .filter(Boolean);

    return (
      <SkuDecisionProvider
        mode={
          submittedSkuEntries.length > 0 || submittedImageEntries.length > 0
            ? "result"
            : "off"
        }
        byId={skuRollup}
        byImageKey={imageChoices}
      >
        <div
          className={`rounded-lg p-6 text-center ${
            approvalDone
              ? "bg-emerald-50 text-emerald-900"
              : rejectionDone
                ? "bg-red-50 text-red-900"
                : "bg-emerald-50 text-emerald-900"
          }`}
        >
          <CheckCircle2
            className={`mx-auto h-10 w-10 ${
              approvalDone
                ? "text-emerald-600"
                : rejectionDone
                  ? "text-red-600"
                  : "text-emerald-600"
            }`}
          />
          <h2 className="mt-3 text-lg font-semibold">
            {approvalDone
              ? "Thank you!"
              : mixed
                ? "Response received"
                : rejectionDone
                  ? "Feedback received"
                  : type === "ready_to_ship"
                    ? "Got it!"
                    : "Response received!"}
          </h2>
          <p
            className={`mt-2 text-sm ${
              approvalDone || (!approvalDone && !rejectionDone)
                ? "text-emerald-800"
                : "text-red-800"
            }`}
          >
            {approvalDone
              ? "Your approval has been recorded. We'll get started right away."
              : mixed
                ? "We recorded which SKUs were approved and which need changes. Our team will be in touch shortly."
                : rejectionDone
                  ? "Thank you for your feedback. Our team will be in touch shortly."
                  : type === "ready_to_ship"
                    ? "You're all set. Contact us anytime to arrange pickup or delivery. You can close this page."
                    : `Thank you — the ${tenantName ?? "team"} has been notified and will review your response shortly. You can close this page.`}
          </p>
          {resultLines.length > 0 ? (
            <ul className="mt-4 space-y-1.5 text-left">
              {resultLines.map((line) => {
                const rejected = line.endsWith("Not approved");
                return (
                  <li
                    key={line}
                    className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm ${
                      rejected
                        ? "bg-red-100/80 text-red-900"
                        : "bg-emerald-100/80 text-emerald-900"
                    }`}
                  >
                    <span className="min-w-0 truncate font-medium">
                      {line.replace(/: (Approved|Not approved)\s*$/, "")}
                    </span>
                    <span className="shrink-0 text-xs font-semibold uppercase tracking-wide">
                      {rejected ? "Not approved" : "Approved"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {rejectionDone && sentReferenceCount > 0 ? (
            <p className="mt-3 text-sm text-red-800">
              {sentReferenceCount} reference file
              {sentReferenceCount === 1 ? "" : "s"} sent to our team.
            </p>
          ) : null}
        </div>
        {orderReview ? <div className="mt-5">{orderReview}</div> : null}
      </SkuDecisionProvider>
    );
  }

  if (type === "customer_approval") {
    const review = perSkuApproval ? (
      <SkuDecisionProvider
        mode="choose"
        skuIds={approvalSkus.map((s) => s.id)}
        byId={skuRollup}
        onChange={(skuId, decision) => {
          setSkuChoices((prev) => ({ ...prev, [skuId]: decision }));
          setError(null);
        }}
        byImageKey={imageChoices}
        pdfPageCountBySku={pdfPageCountBySku}
        setPdfPageCount={(skuId, count) => {
          setPdfPageCountBySku((prev) =>
            prev[skuId] === count ? prev : { ...prev, [skuId]: count }
          );
        }}
        onImageChange={(skuId, assetId, decision) => {
          setImageChoices((prev) => ({
            ...prev,
            [imageDecisionKey(skuId, assetId)]: decision,
          }));
          setError(null);
        }}
      >
        {orderReview}
      </SkuDecisionProvider>
    ) : (
      orderReview
    );

    return (
      <div className="space-y-5">
        {review}

        {!orderReview && metaChips.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {metaChips.map((chip) => (
              <div
                key={chip.label}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
              >
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  {chip.label}
                </p>
                <p className="mt-0.5 text-sm font-medium text-slate-800">
                  {chip.value}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {staffNote?.trim() ? (
          <div className="rounded-r-lg border-l-[3px] border-[#1d4ed8] bg-[#f0f9ff] px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-[#1d4ed8]">
              Note from our team
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
              {staffNote.trim()}
            </p>
          </div>
        ) : null}

        {Object.keys(approvalPdfPageBySku).length === 0 ? (
          <ProofLayerLegend />
        ) : null}

        <div id={RESPOND_REVIEW_FOOTER_ID} className="scroll-mt-4 space-y-5">
        <p className="text-sm font-medium text-slate-700">
          {perSkuApproval
            ? "Please mark each SKU and confirm below:"
            : "Please review and confirm below:"}
        </p>
        <div>
          <Label htmlFor="approval-comment">Comment</Label>
          <Textarea
            id="approval-comment"
            className="mt-1.5"
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setError(null);
            }}
            placeholder={
              perSkuApproval
                ? "Optional note — required if any SKU or image is not approved"
                : "Optional note — required if not approving"
            }
            rows={4}
          />
        </div>
        {perSkuApproval ? (
          approvalSkus
            .map((sku, i) => ({ sku, index: i }))
            .filter(({ sku }) => skuRollup[sku.id] === "rejected")
            .map(({ sku, index }) => (
              <ReferenceDropzone
                key={sku.id}
                label={`Reference files for SKU ${index + 1}${
                  sku.name.trim() ? ` — ${sku.name.trim()}` : ""
                } (optional)`}
                hint="Show us what you want changed — photos, screenshots, or PDFs."
                files={refFiles[sku.id] ?? []}
                disabled={loading}
                onAdd={(list) => addReferenceFiles(sku.id, list)}
                onRemove={(i) => removeReferenceFile(sku.id, i)}
              />
            ))
        ) : (
          <ReferenceDropzone
            label="Not approving? Attach reference files (optional)"
            hint="Show us what you want changed — photos, screenshots, or PDFs. Sent only if you choose Not Approved."
            files={refFiles[REFERENCE_ALL] ?? []}
            disabled={loading}
            onAdd={(list) => addReferenceFiles(REFERENCE_ALL, list)}
            onRemove={(i) => removeReferenceFile(REFERENCE_ALL, i)}
          />
        )}
        {uploadStatus ? (
          <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-600">
            {uploadStatus}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">
            {error}
          </p>
        ) : null}
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
          <span className="font-semibold">Attention:</span> Once confirmed,
          this job will be transferred to production. You will no longer be
          able to make any additional changes.
        </p>
        {perSkuApproval ? (
          <Button
            id={RESPOND_REVIEW_SUBMIT_ID}
            className="h-11 w-full border-2 text-sm font-bold"
            onClick={submitPerSku}
            disabled={loading}
          >
            <Check className="h-4 w-4" /> Submit review
          </Button>
        ) : (
          <div className="flex gap-3">
            <Button
              className="flex-1"
              onClick={() => respond("approved")}
              disabled={loading}
            >
              <Check className="h-4 w-4" /> Approve
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              onClick={() => {
                if (!note.trim()) {
                  setError("Please tell us why the proof was not approved.");
                  return;
                }
                respond(
                  "changes_requested",
                  undefined,
                  referenceUploadsFor(null)
                );
              }}
              disabled={loading}
            >
              <X className="h-4 w-4" /> Not Approved
            </Button>
          </div>
        )}
        </div>
      </div>
    );
  }

  if (type === "ready_to_ship") {
    return (
      <div className="space-y-5">
        <p className="text-sm leading-relaxed text-slate-600">
          Great news — your order is ready for pickup or delivery.
        </p>

        {orderReview}

        {!orderReview && metaChips.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            {metaChips.map((chip) => (
              <div
                key={chip.label}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
              >
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  {chip.label}
                </p>
                <p className="mt-0.5 text-sm font-medium text-slate-800">
                  {chip.value}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        {staffNote?.trim() ? (
          <div className="rounded-r-lg border-l-[3px] border-emerald-600 bg-emerald-50 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
              Note from our team
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
              {staffNote.trim()}
            </p>
          </div>
        ) : null}

        <p className="text-sm leading-relaxed text-slate-600">
          Pickup is available at 306 Boyd St, LA — Mon–Fri 9:30 AM–5:30 PM,
          Saturday until 4:00 PM. To choose delivery or pickup online, ask us to
          resend your shipping link (new notifications include pickup and
          delivery options).
        </p>

        {error ? (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">
            {error}
          </p>
        ) : null}

        <Button
          className="w-full"
          onClick={() => respond("info_submitted")}
          disabled={loading}
        >
          <Check className="h-4 w-4" /> Got it
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {orderReview}

      {!orderReview && metaChips.length > 0 ? (
        <div className="grid grid-cols-2 gap-2">
          {metaChips.map((chip) => (
            <div
              key={chip.label}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
            >
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                {chip.label}
              </p>
              <p className="mt-0.5 text-sm font-medium text-slate-800">
                {chip.value}
              </p>
            </div>
          ))}
        </div>
      ) : null}

      <div>
        <h2 className="text-base font-semibold text-slate-800">
          {itemHeading}
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          We need your file{multiSlot ? "s" : ""} for this item
          {orderNumber ? ` (order ${orderNumber})` : ""} before we can proceed.
          {multiSlot
            ? " Please upload the correct file for each item below,"
            : " Please attach your file below,"}
          {" "}or leave us a note.
        </p>
      </div>

      {staffNote?.trim() ? (
        <div className="rounded-r-lg border-l-[3px] border-[#1d4ed8] bg-[#f0f9ff] px-4 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-[#1d4ed8]">
            Note from our team
          </p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">
            {staffNote.trim()}
          </p>
        </div>
      ) : null}

      <div className="space-y-4">
        {slots.map((slot, index) => (
          <UploadDropzone
            key={`${slot.skuKey ?? "item"}-${index}`}
            label={
              multiSlot
                ? slot.label || `Item ${index + 1}`
                : `Attach files for ${slot.label}`
            }
            files={filesBySlot[index] ?? []}
            disabled={loading}
            onAdd={(list) => addFiles(index, list)}
            onRemove={(fileIndex) => removeFile(index, fileIndex)}
          />
        ))}
      </div>

      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-slate-200" />
        <span className="text-xs text-slate-400">or leave a comment</span>
        <div className="h-px flex-1 bg-slate-200" />
      </div>

      <div>
        <Label
          htmlFor="reply-note"
          className="mb-2 block text-sm font-medium text-slate-700"
        >
          Your reply / comment
        </Label>
        <Textarea
          id="reply-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. 'Sending the file tomorrow morning.' or 'Please use the logo from our last order.'"
          rows={3}
          className="min-h-[80px]"
        />
      </div>

      {error ? (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        onClick={() => respond("info_submitted")}
        disabled={loading || !canSend}
        className="w-full rounded-lg bg-[#1d4ed8] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:bg-[#1e40af] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading ? "Sending…" : "Send reply"}
      </button>
    </div>
  );
}
