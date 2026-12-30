"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CircleHelp,
  Contact,
  Copy,
  Eye,
  EyeOff,
  Mail,
  Phone,
  User,
} from "lucide-react";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { NoteMentionTextarea } from "@/components/board/note-mention-textarea";
import { CustomFieldInput } from "./custom-field-input";
import { ProductMaterialsFields } from "./product-materials-fields";
import { useCrmCatalogState } from "@/lib/use-crm-catalog";
import {
  customFieldDisplay,
  findCatalogProductInfo,
  orderedProductQuestions,
  productFamily,
  productLineRules,
  questionHandledByCustomField,
  questionLabel,
  type ProductQuestion,
} from "@/lib/product-field-rules";
import { SkuEditor, type SkuItem, type PendingSkuImage } from "./sku-editor";
import { DueDateFields } from "./due-date-fields";
import { ApplicationFields } from "./application-fields";
import { OrderQtyField, sumSkuQty } from "./order-qty-field";
import { DEFAULT_PROCESSING_DAYS, type DueDateMode } from "@/lib/due-date";
import { PRIORITY_OPTIONS } from "@/lib/constants";
import { normalizeCustomerContact } from "@/lib/customers";
import {
  findOrderFormField,
  isEmptyFieldValue,
  isOrderSizeDimensionField,
  isValidCustomerContact,
  orderFormFieldLabel,
  orderSizeDimensionRank,
  resolveOrderFormFields,
  validateDueDate,
} from "@/lib/order-form";
import { getFieldLinksCached } from "@/lib/field-links-cache";
import { refreshGdriveFolderHasFiles, useGdriveFolderStatus } from "@/lib/use-gdrive-folder-has-files";
import {
  categoryForProductFromLinks,
  clearTargetsForSourceChange,
  findMatchingOption,
  getFilteredOptions,
  linkedTargetOptions,
  uniqueOptions,
} from "@/lib/field-links";
import {
  isMultiSelectField,
  parseMultiSelectValue,
} from "@/lib/multi-select-fields";
import { categoryForProduct, productsForCategory } from "@/lib/product-data";
import { cn, dateInputValue, localDateInputValue } from "@/lib/utils";
import { formatDesignerOptionLabel } from "@/lib/designer-load";
import {
  catalogSpecHasDisplayValue,
  formatSetSizeValue,
  findMatchingSetSizeOption,
  isSetSizeKey,
  lookupCatalogMap,
  catalogOptionsForField,
  normalizeSpecSelectOptions,
  parseSetSizeValue,
  specKeyCoveredByCustomFields,
  sentenceCaseSpecLabel,
  visibleCatalogToggles,
  isHiddenFloorSpecKey,
  parseSpecDisplay,
  floorSpecDisplayRows,
  namedSizeRow,
} from "@/lib/product-spec-options";
import { cleanSpecRows } from "@/lib/spec-row-filter";
import { isRollDirectionField } from "@/lib/roll-direction";
import { formatPhoneDisplay } from "@/lib/sms-phone";
import { RollDirectionSelect } from "./roll-direction-select";
import { HiddenNotesToggle, NoteHistoryList, type NoteFlagControls } from "./note-history-list";
import { isAutomaticNote, noteEntriesWithIds } from "@/lib/note-history";
import {
  EMPTY_NOTE_FLAGS,
  visibleNoteEntries,
  hiddenNoteEntries,
  type NoteViewer,
} from "@/lib/note-visibility";
import { LabelsPerRollSection } from "./labels-per-roll-section";
import { isRollDisplayRow, isRollLabelCard, isRollSpecKey, type RollKey } from "@/lib/roll-options";
import type {
  Tag,
  CustomField,
  Designer,
  FieldLink,
  NoteEntry,
  OrderSkuImageWithUrl,
} from "@/lib/types";

export interface OrderOwner {
  id: string;
  name: string;
}

export interface OrderFormBodyProps {
  /** Order specs — renders the CRM per-product parameters section. */
  productSpecs?: Record<string, unknown> | null;
  /** Update a per-product spec value (persists into specs.spec_selections on save). */
  onProductSpecChange?: (key: string, value: string) => void;
  /** Toggle a per-product option checkbox (persists into specs.product_options). */
  onProductToggleChange?: (label: string, checked: boolean) => void;
  idPrefix: string;
  customFields: CustomField[];
  owners: OrderOwner[];
  designers: Designer[];
  title: string;
  onTitleChange: (value: string) => void;
  priority: string;
  onPriorityChange: (value: string) => void;
  ownerId: string;
  onOwnerIdChange: (value: string) => void;
  /** @deprecated Order Description removed — kept optional for callers. */
  description?: string;
  onDescriptionChange?: (value: string) => void;
  customerName: string;
  onCustomerNameChange: (value: string) => void;
  customerContact: string;
  onCustomerContactChange: (value: string) => void;
  designerId: string;
  onDesignerIdChange: (value: string) => void;
  designTask: string;
  onDesignTaskChange: (value: string) => void;
  /** Parsed history of past internal note entries (edit mode). */
  noteHistory?: NoteEntry[];
  internalNote: string;
  onInternalNoteChange: (value: string) => void;
  /** Parsed history of past production note entries (edit mode). */
  productionNoteHistory?: NoteEntry[];
  /** Draft text for a new production note (append-only). */
  productionNotes: string;
  onProductionNotesChange: (value: string) => void;
  /**
   * Three-audience notes (customer / designer / production). The production
   * note is {@link productionNotes} above. Customer note stays a single field;
   * designer notes are append-only history like internal/production.
   */
  customerFacingNote?: string;
  onCustomerFacingNoteChange?: (value: string) => void;
  /** Parsed history of past designer note entries (edit mode). */
  designerNoteHistory?: NoteEntry[];
  /** Draft text for a new designer note (append-only). */
  designerNote?: string;
  onDesignerNoteChange?: (value: string) => void;
  /** Show the customer/designer note windows (staff only, not production floor). */
  showAudienceNotes?: boolean;
  /** Show the Customer note field inside the audience notes box (default true). */
  showCustomerNote?: boolean;
  /**
   * Per-note hide / "for production" flags (card modal). When set, hidden notes
   * are left out of the lists and admins get Hide / For production buttons.
   */
  noteFlagControls?: NoteFlagControls;
  /** Who is looking + card column — trims notes for the production floor. */
  noteViewer?: NoteViewer;
  fieldValues: Record<string, unknown>;
  onFieldValueChange: (fieldId: string, value: unknown) => void;
  skus: SkuItem[];
  onSkusChange: (value: SkuItem[]) => void;
  dueDate: string;
  onDueDateChange: (value: string) => void;
  dueDateMode?: DueDateMode;
  onDueDateModeChange?: (mode: DueDateMode) => void;
  dueProcessingDays?: number;
  onDueProcessingDaysChange?: (days: number) => void;
  /** Original due date when editing — allows saving unchanged legacy past dates. */
  previousDueDate?: string | null;
  /** CRM relative due hint when calendar date is not set yet. */
  dueDateHint?: string | null;
  orderId?: string;
  skuImagesBySkuId?: Record<string, OrderSkuImageWithUrl[]>;
  /** Local pending images while creating an order (no orderId yet). */
  pendingImagesBySkuId?: Record<string, PendingSkuImage[]>;
  onPendingImagesChange?: (skuId: string, next: PendingSkuImage[]) => void;
  /** Saves a newly added SKU row before gallery uploads can attach to it. */
  ensureSkuPersisted?: (skuId: string) => Promise<string | null>;
  /** `specs.skus_staff_edited_at` of the saved order (edit modal only). */
  skusStaffEditedAt?: string | null;
  /** Raw free-form SKU list text (`specs.skus_text`, edit modal only). */
  skusText?: string;
  onSkusTextChange?: (next: string) => void;
  /**
   * Labels per roll (roll-label cards): change one roll key
   * (QTY_PER_ROLL / _MODE / MIN_ / MAX_LABELS_PER_ROLL). When unset the
   * section is not shown.
   */
  onRollValueChange?: (key: RollKey, value: string) => void;
  readOnly?: boolean;
  /**
   * When set, overrides `readOnly` for the Assigned designer control only
   * (e.g. allow designer changes on otherwise view-only tickets).
   */
  designerReadOnly?: boolean;
  /** When true, fields with no value are hidden. Defaults to true (eye closed). */
  hideEmpty?: boolean;
  /** Hide order number field (shown in modal title when editing existing orders). */
  hideOrderNumberField?: boolean;
  /** Hide priority and due date fields (rendered elsewhere in the modal). */
  hidePriorityAndDueDateFields?: boolean;
  /** Require a fixed due date (create order / quote). */
  dueDateRequired?: boolean;
  /**
   * Application days / production date — shown when Product-box Application
   * checkbox is ON (no second checkbox here).
   */
  applicationEnabled?: boolean;
  applicationDays?: number;
  onApplicationDaysChange?: (days: number) => void;
  /** Hide owner field (rendered in the modal header bar). */
  hideOwnerField?: boolean;
  /** Hide customer name/contact fields (shown in the modal header dropdown instead). */
  hideCustomerSection?: boolean;
  /**
   * Connected-mode orders: hide Workflow custom print fields and the v1 CRM
   * ProductSpecsSection. SKUs / qty / notes stay.
   */
  hidePrintCustomFields?: boolean;
  /** When false, do not auto-fill Category from Product (card detail). */
  autoInferCategory?: boolean;
  /** Rendered inside the print-fields card when custom print fields are hidden. */
  printFieldsSlot?: ReactNode;
  tags?: Tag[];
  tagId?: string;
  onTagIdChange?: (value: string) => void;
}

type SpecFieldOptions = Record<string, unknown>;

function ProductSpecsSection({
  specs,
  fieldOptions,
  toggles,
  sizeHint,
  onChange,
  onToggle,
  customFieldNames = [],
  hideKeysCoveredByCustomFields = false,
  hideEmpty = false,
  hideRollKeys = false,
  questions = null,
}: {
  hideRollKeys?: boolean;
  /**
   * The product's own CRM questions in CRM order (null = product not in the
   * catalog → old behaviour: every field_options key).
   */
  questions?: ProductQuestion[] | null;
  specs?: Record<string, unknown> | null;
  fieldOptions?: SpecFieldOptions | null;
  toggles?: { key: string; label: string }[] | null;
  sizeHint?: { width: unknown; height: unknown };
  onChange?: (key: string, value: string) => void;
  onToggle?: (label: string, checked: boolean) => void;
  customFieldNames?: string[];
  hideKeysCoveredByCustomFields?: boolean;
  hideEmpty?: boolean;
}) {
  const s = (specs && typeof specs === "object" ? specs : {}) as Record<string, unknown>;
  const selRaw = s.spec_selections;
  const sel: Record<string, unknown> =
    selRaw && typeof selRaw === "object" && !Array.isArray(selRaw)
      ? (selRaw as Record<string, unknown>)
      : {};
  const allFoKeys = fieldOptions ? Object.keys(fieldOptions) : [];
  const hideCovered = hideKeysCoveredByCustomFields || hideEmpty;
  const questionKeys = questions ? questions.map((q) => q.key) : null;
  const questionRank = (k: string) => {
    if (!questionKeys) return 0;
    const i = questionKeys.indexOf(k);
    return i === -1 ? questionKeys.length : i;
  };
  const storedSel = (k: string) =>
    sel[k] != null && String(sel[k]).trim() !== "";
  const foKeys = allFoKeys
    .filter(
      (k) =>
        !isHiddenFloorSpecKey(k) &&
        !(hideRollKeys && isRollSpecKey(k)) &&
        (!hideCovered || !specKeyCoveredByCustomFields(k, customFieldNames)) &&
        // Only the product's own questions (CRM builder: product.fields), but
        // never drop a key the card already holds a value for.
        (!questionKeys || questionKeys.includes(k) || storedSel(k)) &&
        !(questionKeys && k.toUpperCase() === "QUANTITY")
    )
    .sort((a, b) => questionRank(a) - questionRank(b));
  const labelFor = (k: string) =>
    questions?.find((q) => q.key === k)?.label ?? sentenceCaseSpecLabel(k);
  // Product questions with no option list (number / text / yes-no) that no
  // Workflow custom field or catalog toggle already asks.
  const toggleKeys = new Set((toggles ?? []).map((t) => t.key.toUpperCase()));
  const freeQuestions = (questions ?? []).filter((q) => {
    const k = q.key;
    if (allFoKeys.includes(k)) return false;
    if (toggleKeys.has(k.toUpperCase())) return false;
    if (isHiddenFloorSpecKey(k)) return false;
    if (hideRollKeys && isRollSpecKey(k)) return false;
    if (/^(SET_SIZE|CUSTOM_SIZE)(_3)?$/i.test(k) && !/_3$/.test(k)) return false;
    if (questionHandledByCustomField(k, customFieldNames)) return false;
    if (hideEmpty && !storedSel(k)) return false;
    return true;
  });
  // Roll keys are edited in the "Labels per roll" section when it is shown.
  const floorRows = floorSpecDisplayRows(s.spec_display).filter(
    (row) => !hideRollKeys || !isRollDisplayRow(row)
  );
  const hasSpecDisplay = parseSpecDisplay(s.spec_display).length > 0;
  const specCurrentValue = (k: string) => {
    const fromSpecs = sel[k] != null ? String(sel[k]).trim() : "";
    const fromSize = isSetSizeKey(k)
      ? formatSetSizeValue(sizeHint?.width, sizeHint?.height)
      : "";
    return fromSpecs || fromSize;
  };
  const visibleFoKeys = hideEmpty
    ? foKeys.filter((k) => catalogSpecHasDisplayValue(specCurrentValue(k)))
    : foKeys;
  // Width / Height empty: show the size the customer picked, first, unless a
  // size row is already on the card.
  const sizeRow = namedSizeRow(s, sizeHint);
  const sizeShown =
    visibleFoKeys.some(isSetSizeKey) ||
    freeQuestions.some((q) => isSetSizeKey(q.key)) ||
    floorRows.some((row) => isSetSizeKey(row.key));
  const specDisplay =
    sizeRow && !sizeShown ? [sizeRow, ...floorRows] : floorRows;
  const opts = Array.isArray(s.product_options)
    ? (s.product_options as unknown[]).map(String).filter(Boolean)
    : [];
  // Catalog option checkboxes. Hide-empty cards omit ones CRM did not select.
  const toggleList = visibleCatalogToggles(toggles, opts, hideEmpty, {
    customFieldNames,
    hideCovered,
  });
  const cuttingRaw =
    typeof s.cutting_type === "string" ? s.cutting_type.trim() : "";
  const cutting =
    cuttingRaw &&
    !(hideCovered && specKeyCoveredByCustomFields("DIE_METHOD", customFieldNames)) &&
    !(hideCovered && specKeyCoveredByCustomFields("CUTTING_TYPE", customFieldNames))
      ? cuttingRaw
      : "";
  // Stored spec values that have no catalog options (shown read-only).
  // Q13: when spec_display is present, floor = custom fields + filtered spec_display.
  const readonlyRows = hasSpecDisplay
    ? []
    : cleanSpecRows(Object.entries(sel).filter(([k, v]) => {
        if (v == null || String(v).trim() === "") return false;
        if (isHiddenFloorSpecKey(k)) return false;
        if (hideRollKeys && isRollSpecKey(k)) return false;
        if (allFoKeys.includes(k)) return false;
        if (freeQuestions.some((q) => q.key === k)) return false;
        if (sizeRow && isSetSizeKey(k)) return false;
        if (
          hideCovered &&
          specKeyCoveredByCustomFields(k, customFieldNames)
        ) {
          return false;
        }
        return true;
      }).map(([key, value]) => ({ key, value })));
  if (
    visibleFoKeys.length === 0 &&
    freeQuestions.length === 0 &&
    toggleList.length === 0 &&
    readonlyRows.length === 0 &&
    specDisplay.length === 0 &&
    opts.length === 0 &&
    !cutting
  ) {
    return null;
  }
  return (
    <div className="space-y-3">
      {visibleFoKeys.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {visibleFoKeys.map((k) => {
            const options = normalizeSpecSelectOptions(fieldOptions?.[k]);
            const fromSpecs = sel[k] != null ? String(sel[k]).trim() : "";
            const fromSize = isSetSizeKey(k)
              ? formatSetSizeValue(sizeHint?.width, sizeHint?.height)
              : "";
            const currentRaw = fromSpecs || fromSize;
            const matched = isSetSizeKey(k)
              ? findMatchingSetSizeOption(options, currentRaw)
              : options.find(
                  (o) => o.value === currentRaw || o.label === currentRaw
                ) ?? null;
            const current = matched?.value ?? currentRaw;
            const known = Boolean(matched);
            const customLabel =
              isSetSizeKey(k) && fromSize && !known
                ? `Custom ${fromSize.replace(/x/gi, " × ")}`
                : current;
            const isRollDir =
              k.replace(/[\s-]+/g, "_").toUpperCase() === "ROLL_DIRECTION";
            if (isRollDir) {
              return (
                <RollDirectionSelect
                  key={k}
                  label={labelFor(k)}
                  value={current}
                  onChange={(v) => onChange?.(k, v ?? "")}
                  readOnly={!onChange}
                />
              );
            }
            return (
              <label key={k} className="block">
                <span className="mb-1 block text-sm font-medium text-slate-700">
                  {labelFor(k)}
                </span>
                <Select
                  value={current}
                  onChange={(e) => onChange?.(k, e.target.value)}
                  disabled={!onChange}
                >
                  <option value="">
                    {isSetSizeKey(k) && options.length > 0
                      ? "Choose set size…"
                      : "—"}
                  </option>
                  {!known && current ? (
                    <option value={current}>{customLabel}</option>
                  ) : null}
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </label>
            );
          })}
        </div>
      ) : null}
      {freeQuestions.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {freeQuestions.map((q) => {
            const current = sel[q.key] != null ? String(sel[q.key]) : "";
            if (q.type === "boolean") {
              const yes = /^(yes|true|1|on)$/i.test(current.trim());
              const no = /^(no|false|0|off)$/i.test(current.trim());
              return (
                <label key={q.key} className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700">
                    {q.label}
                  </span>
                  <Select
                    value={yes ? "Yes" : no ? "No" : current}
                    onChange={(e) => onChange?.(q.key, e.target.value)}
                    disabled={!onChange}
                  >
                    <option value="">—</option>
                    {!yes && !no && current ? (
                      <option value={current}>{current}</option>
                    ) : null}
                    <option value="Yes">Yes</option>
                    <option value="No">No</option>
                  </Select>
                </label>
              );
            }
            return (
              <div key={q.key}>
                <Label>{q.label}</Label>
                <Input
                  type={q.type === "number" ? "number" : "text"}
                  value={current}
                  readOnly={!onChange}
                  placeholder={
                    q.type === "dimensions" ? "e.g. 4 x 2 x 6" : undefined
                  }
                  onChange={(e) => onChange?.(q.key, e.target.value)}
                />
              </div>
            );
          })}
        </div>
      ) : null}
      {toggleList.length > 0 ? (
        <div className="flex flex-wrap gap-x-5 gap-y-2 pt-0.5">
          {toggleList.map((t) => {
            const checked = opts.some(
              (o) => o.toLowerCase() === t.label.toLowerCase(),
            );
            return (
              <label
                key={t.key}
                className="flex items-center gap-2 text-sm text-slate-700"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!onToggle}
                  onChange={(e) => onToggle?.(t.label, e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                {t.label}
              </label>
            );
          })}
        </div>
      ) : null}
      {specDisplay.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {specDisplay.map((row) => {
            const isRollDir =
              row.key.replace(/[\s-]+/g, "_").toUpperCase() ===
              "ROLL_DIRECTION";
            if (isRollDir) {
              return (
                <RollDirectionSelect
                  key={row.key || row.label}
                  label={row.label || "Roll Direction"}
                  value={row.value}
                  onChange={() => {}}
                  readOnly
                />
              );
            }
            return (
            <div key={row.key || row.label}>
              <Label>{row.label}</Label>
              <Input
                readOnly
                value={row.value}
                className="bg-white text-slate-800"
              />
            </div>
            );
          })}
        </div>
      ) : null}
      {readonlyRows.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {readonlyRows.map((row) => (
            <div key={row.key}>
              <Label>{row.label}</Label>
              <Input
                readOnly
                value={row.value}
                className="bg-white text-slate-800"
              />
            </div>
          ))}
        </div>
      ) : null}
      {cutting ||
      opts.some(
        (o) => !toggleList.some((t) => t.label.toLowerCase() === o.toLowerCase()),
      ) ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {cutting ? (
            <span className="rounded-md bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">
              Cutting: {cutting}
            </span>
          ) : null}
          {opts
            .filter(
              (o) =>
                !toggleList.some((t) => t.label.toLowerCase() === o.toLowerCase()),
            )
            .map((o) => (
              <span key={o} className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                {o}
              </span>
            ))}
        </div>
      ) : null}
    </div>
  );
}

export function OrderFormBody({
  productSpecs,
  onProductSpecChange,
  onProductToggleChange,
  idPrefix,
  customFields,
  owners,
  designers,
  title,
  onTitleChange,
  priority,
  onPriorityChange,
  ownerId,
  onOwnerIdChange,
  customerName,
  onCustomerNameChange,
  customerContact,
  onCustomerContactChange,
  designerId,
  onDesignerIdChange,
  designTask,
  onDesignTaskChange,
  noteHistory,
  internalNote,
  onInternalNoteChange,
  productionNoteHistory,
  productionNotes,
  onProductionNotesChange,
  customerFacingNote = "",
  onCustomerFacingNoteChange,
  designerNoteHistory,
  designerNote = "",
  onDesignerNoteChange,
  showAudienceNotes = false,
  showCustomerNote = true,
  noteFlagControls,
  noteViewer,
  fieldValues,
  onFieldValueChange,
  skus,
  onSkusChange,
  dueDate,
  onDueDateChange,
  dueDateMode = "fixed",
  onDueDateModeChange,
  dueProcessingDays = DEFAULT_PROCESSING_DAYS,
  onDueProcessingDaysChange,
  previousDueDate,
  dueDateHint = null,
  orderId,
  skuImagesBySkuId,
  pendingImagesBySkuId,
  onPendingImagesChange,
  ensureSkuPersisted,
  skusStaffEditedAt = null,
  skusText,
  onSkusTextChange,
  onRollValueChange,
  readOnly = false,
  designerReadOnly,
  hideEmpty: hideEmptyProp = true,
  hideOrderNumberField = false,
  hidePriorityAndDueDateFields = false,
  dueDateRequired = false,
  applicationEnabled = false,
  applicationDays = 1,
  onApplicationDaysChange,
  hideOwnerField = false,
  hideCustomerSection = false,
  hidePrintCustomFields = false,
  autoInferCategory = true,
  printFieldsSlot,
  tags = [],
  tagId = "",
  onTagIdChange,
}: OrderFormBodyProps) {
  const resolved = resolveOrderFormFields(customFields);
  const { artworkField, orderQtyField, printFields } = resolved;
  const {
    catalog: crmCatalog,
    status: catalogStatus,
    error: catalogError,
    retry: retryCatalog,
  } = useCrmCatalogState();
  const designerFieldReadOnly = designerReadOnly ?? readOnly;
  const [hideEmpty, setHideEmpty] = useState(hideEmptyProp);
  // Note lists actually shown: ids for every entry, minus admin-hidden ones,
  // trimmed to production-relevant notes for the production floor.
  const noteFlags = noteFlagControls?.flags ?? EMPTY_NOTE_FLAGS;
  const visibleNotes = (
    entries: NoteEntry[] | undefined,
    thread: "internal" | "production" | "designer"
  ) => {
    const withIds = noteEntriesWithIds(entries ?? []);
    if (!noteFlagControls && !noteViewer) return withIds;
    return visibleNoteEntries(
      withIds,
      thread,
      noteFlags,
      noteViewer ?? { role: null, columnName: null }
    );
  };
  // Admin-hidden notes, offered back through an inline "Show hidden" toggle.
  const hiddenNotes = (
    entries: NoteEntry[] | undefined,
    thread: "internal" | "production" | "designer"
  ) =>
    noteFlagControls?.canManage
      ? hiddenNoteEntries(noteEntriesWithIds(entries ?? []), thread, noteFlags)
      : [];
  const hiddenInternalNotes = hiddenNotes(noteHistory, "internal");
  const hiddenProductionNotes = hiddenNotes(productionNoteHistory, "production");
  const hiddenDesignerNotes = hiddenNotes(designerNoteHistory, "designer");
  const visibleInternalNotes = visibleNotes(noteHistory, "internal");
  // Automatic "Placed by …" notes fold away (click to show) — Hayk 2026-11-29.
  const humanInternalNotes = visibleInternalNotes.filter((e) => !isAutomaticNote(e));
  const autoInternalNotes = visibleInternalNotes.filter((e) => isAutomaticNote(e));
  const [showAutoNotes, setShowAutoNotes] = useState(false);
  const visibleProductionNotes = visibleNotes(productionNoteHistory, "production");
  const visibleDesignerNotes = visibleNotes(designerNoteHistory, "designer");
  const [artworkCopied, setArtworkCopied] = useState(false);
  const [dueDateError, setDueDateError] = useState<string | null>(null);
  const [customerLookupHint, setCustomerLookupHint] = useState<string | null>(
    null
  );
  const nameEditedRef = useRef(false);
  const lookupSeqRef = useRef(0);
  const lastLookupKeyRef = useRef<string | null>(null);
  /** Avoid stale closure when deciding whether lookup may overwrite the name. */
  const customerNameRef = useRef(customerName);
  customerNameRef.current = customerName;

  interface CustomerSuggestion {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    company: string | null;
  }
  const [nameSuggestions, setNameSuggestions] = useState<CustomerSuggestion[]>([]);
  const [showNameDropdown, setShowNameDropdown] = useState(false);
  const nameSeqRef = useRef(0);
  const nameWrapperRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [contactSuggestions, setContactSuggestions] = useState<CustomerSuggestion[]>([]);
  const [showContactDropdown, setShowContactDropdown] = useState(false);
  const contactSeqRef = useRef(0);
  const contactWrapperRef = useRef<HTMLDivElement>(null);
  const contactInputRef = useRef<HTMLInputElement>(null);
  const normalizedDueDate = dateInputValue(dueDate);
  const minDueDate = localDateInputValue();
  const artworkValue = artworkField
    ? String(fieldValues[artworkField.id] ?? "").trim()
    : "";
  const driveFolderHint = artworkValue || designTask.trim();
  const driveStatus = useGdriveFolderStatus(orderId, driveFolderHint);
  const finalProdHasFiles = driveStatus.hasFiles;
  const designerFolderHasFiles = driveStatus.hasDesignerFiles;
  const designerFolderUrl = driveStatus.designerUrl || designTask.trim();
  const finalFolderUrl = driveStatus.finalUrl || artworkValue;

  const [fieldLinks, setFieldLinks] = useState<FieldLink[]>([]);

  // When opening a card, re-check Final production so Copy Link / order # go green.
  useEffect(() => {
    if (!orderId || !/^https?:\/\//i.test(driveFolderHint)) return;
    const timer = window.setTimeout(() => {
      void refreshGdriveFolderHasFiles(orderId);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [orderId, driveFolderHint]);

  useEffect(() => {
    let cancelled = false;
    void getFieldLinksCached().then((links) => {
      if (!cancelled) setFieldLinks(links);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function handleLinkedFieldChange(fieldId: string, value: unknown) {
    onFieldValueChange(fieldId, value);
    if (readOnly) return;
    for (const targetId of clearTargetsForSourceChange(fieldLinks, fieldId)) {
      if (!isEmptyFieldValue(fieldValues[targetId])) {
        onFieldValueChange(targetId, "");
      }
    }

    // Filling Die text auto-checks Die Cut.
    const dieField = findOrderFormField(customFields, "Die");
    const dieCutField = findOrderFormField(customFields, "Die Cut");
    if (
      dieField &&
      dieCutField &&
      fieldId === dieField.id &&
      !isEmptyFieldValue(value) &&
      !fieldValues[dieCutField.id]
    ) {
      onFieldValueChange(dieCutField.id, true);
    }
  }

  function handleSkusChange(next: SkuItem[]) {
    onSkusChange(next);
    if (!orderQtyField || readOnly) return;
    onFieldValueChange(
      orderQtyField.id,
      next.length === 0 ? null : sumSkuQty(next)
    );
  }
  const categoryField =
    printFields.find((f) => f.name === "Category") ??
    printFields.find((f) => f.name.trim().toLowerCase() === "category");
  const productField =
    printFields.find((f) => f.name === "Product") ??
    printFields.find((f) => f.name.trim().toLowerCase() === "product");
  const materialsField =
    printFields.find((f) => f.name === "Materials") ??
    printFields.find((f) => f.name.trim().toLowerCase() === "materials");
  const widthField = findOrderFormField(customFields, "Width");
  const heightField = findOrderFormField(customFields, "Height");
  const useCascadingProductMaterials = Boolean(productField && materialsField);
  const cascadingFieldIds = useCascadingProductMaterials
    ? new Set(
        [categoryField?.id, productField!.id, materialsField!.id].filter(
          Boolean
        ) as string[]
      )
    : new Set<string>();

  const rollDirectionCustomField = customFields.find((f) =>
    isRollDirectionField(f)
  );
  const showRollSection =
    Boolean(onRollValueChange) &&
    isRollLabelCard({
      specs: productSpecs,
      productName: productField
        ? String(fieldValues[productField.id] ?? "")
        : null,
      rollDirectionValue: rollDirectionCustomField
        ? fieldValues[rollDirectionCustomField.id]
        : null,
    });

  // The card's product → its CRM question rules (same as the quote builder).
  const currentProductName = productField
    ? String(fieldValues[productField.id] ?? "").trim()
    : "";
  const currentCategoryName = categoryField
    ? String(fieldValues[categoryField.id] ?? "").trim()
    : "";
  const catalogProduct =
    findCatalogProductInfo(crmCatalog?.products, currentProductName) ??
    // Alias match ("Labels (Roll)" ↔ "Roll Labels"), same as the option maps.
    (currentProductName
      ? (crmCatalog?.products ?? []).find((p) =>
          Boolean(lookupCatalogMap({ [p.name]: true }, currentProductName))
        ) ?? null
      : null);
  const lineRules = catalogProduct
    ? productLineRules(catalogProduct, {
        material: materialsField
          ? String(fieldValues[materialsField.id] ?? "")
          : null,
      })
    : null;
  const productQuestions = catalogProduct
    ? orderedProductQuestions(catalogProduct)
    : null;
  const cardFamily = productFamily({
    product: currentProductName,
    category: currentCategoryName,
  });
  // Product known to the catalog but not in it → old Workflow lists, labelled.
  const productNotInCatalog =
    catalogStatus === "ready" &&
    Boolean(crmCatalog) &&
    Boolean(currentProductName) &&
    !lookupCatalogMap(crmCatalog?.materialsByProduct, currentProductName);

  const savedOnlyFieldIds = new Set<string>();
  const visiblePrintFields = printFields
    .filter((f) => !cascadingFieldIds.has(f.id))
    .filter((f) => {
      const display = customFieldDisplay({
        fieldName: f.name,
        value: fieldValues[f.id],
        rules: lineRules,
        family: cardFamily,
        hideEmpty,
      });
      if (display === "hide") return false;
      if (display === "saved") {
        savedOnlyFieldIds.add(f.id);
        return true;
      }
      if (!hideEmpty) return true;
      const name = f.name.trim().toLowerCase();
      if (name === "die cut") {
        const dieField = findOrderFormField(customFields, "Die");
        if (dieField && !isEmptyFieldValue(fieldValues[dieField.id])) {
          return false;
        }
      }
      return true;
    });
  // CRM question order for the print fields this product asks.
  const fieldQuestionRank = (f: CustomField) => {
    if (!productQuestions) return 0;
    const key = (
      {
        finishing: ["FINISHING", "LAMINATION"],
        "special effects": ["SPECIAL_EFFECTS"],
        "roll direction": ["ROLL_DIRECTION"],
        "color mode": ["COLOR_MODE"],
        sides: ["SIDES", "DOUBLE_SIDED"],
        die: ["DIE", "CUTTING"],
        "die cut": ["DIE", "CUTTING"],
        perforation: ["PERFORATION"],
      } as Record<string, string[]>
    )[f.name.trim().toLowerCase()];
    if (!key) return productQuestions.length;
    const i = productQuestions.findIndex((q) =>
      key.includes(q.key.toUpperCase())
    );
    return i === -1 ? productQuestions.length : i;
  };
  const savedOnlyPrintFields = visiblePrintFields.filter((f) =>
    savedOnlyFieldIds.has(f.id)
  );
  const askedPrintFields = visiblePrintFields.filter(
    (f) => !savedOnlyFieldIds.has(f.id)
  );
  const sizePrintFields = askedPrintFields
    .filter((f) => isOrderSizeDimensionField(f.name))
    .sort(
      (a, b) =>
        orderSizeDimensionRank(a.name) - orderSizeDimensionRank(b.name)
    );
  const otherPrintFields = askedPrintFields
    .filter((f) => !isOrderSizeDimensionField(f.name))
    .map((f, i) => ({ f, i }))
    .sort((a, b) => fieldQuestionRank(a.f) - fieldQuestionRank(b.f) || a.i - b.i)
    .map(({ f }) => f);

  function renderPrintField(field: CustomField) {
    // Finishing / Special effects follow the chosen product's CRM catalog list
    // (same source the CRM quote builders use). Unknown product → old list.
    const productForOptions = productField
      ? String(fieldValues[productField.id] ?? "").trim()
      : "";
    const catalogOptions =
      field.field_type === "select"
        ? catalogOptionsForField(field.name, productForOptions, crmCatalog)
        : null;
    const catalogDriven = ["finishing", "special effects"].includes(
      field.name.trim().toLowerCase()
    );
    const filteredOptions =
      catalogOptions ??
      (field.field_type === "select" &&
      catalogDriven &&
      catalogStatus !== "ready" &&
      !crmCatalog
        ? [] // loading / failed: current value only, never the full list
        : field.field_type === "select"
          ? getFilteredOptions(field, fieldValues, fieldLinks)
          : uniqueOptions(field.options));
    const current = fieldValues[field.id];
    let optionsWithCurrent = filteredOptions;
    if (field.field_type === "select" && current != null && current !== "") {
      if (isMultiSelectField(field)) {
        const parts = parseMultiSelectValue(current, filteredOptions);
        const extras = parts.filter((p) => !filteredOptions.includes(p));
        if (extras.length > 0) {
          optionsWithCurrent = uniqueOptions([...filteredOptions, ...extras]);
        }
      } else if (
        typeof current === "string" &&
        !filteredOptions.includes(current)
      ) {
        optionsWithCurrent = uniqueOptions([current, ...filteredOptions]);
      }
    }

    return (
      <CustomFieldInput
        key={field.id}
        field={{
          ...field,
          name: field.name,
          options: optionsWithCurrent,
        }}
        label={
          field.name.toLowerCase() === "die cut" && field.field_type === "text"
            ? "Die"
            : orderFormFieldLabel(field.name)
        }
        value={current}
        onChange={(v) => handleLinkedFieldChange(field.id, v)}
        readOnly={readOnly}
      />
    );
  }

  /** Prefer field_links for Category→Product when that link exists. */
  const productOptionsOverride = (() => {
    if (!categoryField || !productField) return null;
    const category = String(fieldValues[categoryField.id] ?? "").trim();
    const fromCrm = crmCatalog
      ? lookupCatalogMap(crmCatalog.productsByCategory, category)
      : null;
    // Catalog still loading / failed: never show the unfiltered product list.
    if (!crmCatalog) return [];
    if (!category) return [];
    if (fromCrm) return fromCrm;
    // Category genuinely not in the CRM catalog → old Workflow list (labelled).
    const linked = linkedTargetOptions(
      fieldLinks,
      categoryField.id,
      productField,
      category
    );
    if (linked === null) return null;
    // Link exists but Category not chosen yet → no products (force pick Category).
    if (!category) return [];
    return linked;
  })();

  /** Prefer field_links for Product→Materials when that link exists. */
  const materialOptionsOverride = (() => {
    if (!productField || !materialsField) return null;
    const product = String(fieldValues[productField.id] ?? "").trim();
    const fromCrm = crmCatalog
      ? lookupCatalogMap(crmCatalog.materialsByProduct, product)
      : null;
    // Catalog still loading / failed: never show every material.
    if (!crmCatalog) return [];
    if (!product) return [];
    if (fromCrm) return fromCrm;
    // Product genuinely not in the CRM catalog → old Workflow list (labelled).
    const linked = linkedTargetOptions(
      fieldLinks,
      productField.id,
      materialsField,
      product
    );
    if (linked === null) return null;
    return linked;
  })();

  // Live CRM per-product field set (pouch zipper/seal/gusset, combo label sizes,
  // apparel color/print, box 3D size…) — drives the editable specs section.
  const categoryNotInCatalog =
    Boolean(crmCatalog) &&
    Boolean(currentCategoryName) &&
    !lookupCatalogMap(crmCatalog?.productsByCategory, currentCategoryName);
  const productSpecFieldOptions: SpecFieldOptions | null = (() => {
    const map = crmCatalog?.fieldOptionsByProduct;
    if (!map || !currentProductName) return null;
    return lookupCatalogMap(map, currentProductName);
  })();

  const productToggles: { key: string; label: string }[] | null = (() => {
    const map = crmCatalog?.optionTogglesByProduct;
    if (!map || !currentProductName) return null;
    return lookupCatalogMap(map, currentProductName);
  })();

  function handleCategoryLinkedChange(value: unknown) {
    if (!categoryField) return;
    // Stores the exact option string (including emoji prefixes).
    handleLinkedFieldChange(categoryField.id, value);
    if (readOnly || !productField) return;
    const cat = String(value ?? "").trim();
    if (!cat) return;
    const opts =
      linkedTargetOptions(fieldLinks, categoryField.id, productField, cat) ??
      productsForCategory(cat, productField.options);
    if (opts.length === 1) {
      handleLinkedFieldChange(productField.id, opts[0]);
    }
  }

  function handleProductLinkedChange(value: unknown) {
    if (!productField) return;
    handleLinkedFieldChange(productField.id, value);
  }

  async function copyArtworkLink() {
    const url = finalFolderUrl;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setArtworkCopied(true);
      setTimeout(() => setArtworkCopied(false), 1500);
    } catch {
      // ignore clipboard failures
    }
    if (orderId) {
      void refreshGdriveFolderHasFiles(orderId);
    }
  }

  function openArtworkFolder() {
    if (orderId) {
      void refreshGdriveFolderHasFiles(orderId);
    }
  }

  useEffect(() => {
    // Card detail hides this section; do not reset/edit name via contact lookup.
    if (readOnly || hideCustomerSection) return;

    const normalized = normalizeCustomerContact(customerContact);
    const lookupKey = normalized
      ? `${normalized.kind}:${normalized.value}`
      : null;
    if (lookupKey !== lastLookupKeyRef.current) {
      nameEditedRef.current = false;
      lastLookupKeyRef.current = lookupKey;
      if (!lookupKey) setCustomerLookupHint(null);
    }
  }, [customerContact, readOnly, hideCustomerSection]);

  useEffect(() => {
    // Skip on card detail (customer UI is elsewhere) so opening a ticket does
    // not overwrite the saved name and falsely mark the form dirty.
    if (readOnly || hideCustomerSection) return;

    if (!isValidCustomerContact(customerContact)) {
      setCustomerLookupHint(null);
      return;
    }

    const seq = ++lookupSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const normalized = normalizeCustomerContact(customerContact);
        const params = new URLSearchParams();
        if (normalized?.kind === "email") {
          params.set("email", normalized.value);
        } else if (normalized?.kind === "phone") {
          params.set("phone", normalized.value);
        } else {
          params.set("contact", customerContact);
        }
        const res = await fetch(`/api/customers/lookup?${params}`);
        if (seq !== lookupSeqRef.current) return;
        if (!res.ok) {
          setCustomerLookupHint(null);
          return;
        }
        const json = (await res.json()) as {
          name?: string;
          email?: string | null;
          phone?: string | null;
        } | null;
        if (seq !== lookupSeqRef.current) return;
        if (!json) {
          setCustomerLookupHint(null);
          return;
        }
        // Only fill an empty name — never replace a value already on the form.
        const filledName =
          !nameEditedRef.current &&
          json.name &&
          !customerNameRef.current.trim();
        if (filledName && json.name) {
          onCustomerNameChange(json.name);
        }
        const extraContact =
          normalized?.kind === "phone" && json.email
            ? json.email
            : normalized?.kind === "email" && json.phone
              ? json.phone
              : null;
        if (filledName || extraContact) {
          setCustomerLookupHint(
            extraContact
              ? filledName
                ? `Existing customer found — fields auto-filled (also on file: ${extraContact})`
                : `Existing customer on file (also: ${extraContact})`
              : "Existing customer found — fields auto-filled"
          );
        } else {
          setCustomerLookupHint("Existing customer found");
        }
      } catch {
        if (seq !== lookupSeqRef.current) return;
        setCustomerLookupHint(null);
      }
    }, 300);

    return () => window.clearTimeout(timer);
  }, [customerContact, onCustomerNameChange, readOnly, hideCustomerSection]);

  // Name-based search: debounce and fetch matching customers (starts at 5 chars)
  useEffect(() => {
    if (readOnly || hideCustomerSection || customerName.trim().length < 5) {
      setNameSuggestions([]);
      setShowNameDropdown(false);
      return;
    }
    const seq = ++nameSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/customers/search?q=${encodeURIComponent(customerName.trim())}`
        );
        if (seq !== nameSeqRef.current) return;
        if (!res.ok) { setNameSuggestions([]); return; }
        const json = (await res.json()) as { customers: CustomerSuggestion[] };
        if (seq !== nameSeqRef.current) return;
        setNameSuggestions(json.customers ?? []);
        setShowNameDropdown((json.customers ?? []).length > 0);
      } catch {
        if (seq !== nameSeqRef.current) return;
        setNameSuggestions([]);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [customerName, readOnly, hideCustomerSection]);

  // Close name dropdown on outside click
  useEffect(() => {
    if (!showNameDropdown) return;
    function handler(e: MouseEvent) {
      if (nameWrapperRef.current && !nameWrapperRef.current.contains(e.target as Node)) {
        setShowNameDropdown(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showNameDropdown]);

  // Contact field search (phone/email prefix, 5+ chars)
  useEffect(() => {
    if (readOnly || hideCustomerSection || customerContact.trim().length < 5) {
      setContactSuggestions([]);
      setShowContactDropdown(false);
      return;
    }
    const seq = ++contactSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/customers/search?contact=${encodeURIComponent(customerContact.trim())}`
        );
        if (seq !== contactSeqRef.current) return;
        if (!res.ok) { setContactSuggestions([]); return; }
        const json = (await res.json()) as { customers: CustomerSuggestion[] };
        if (seq !== contactSeqRef.current) return;
        setContactSuggestions(json.customers ?? []);
        setShowContactDropdown((json.customers ?? []).length > 0);
      } catch {
        if (seq !== contactSeqRef.current) return;
        setContactSuggestions([]);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [customerContact, readOnly, hideCustomerSection]);

  // Close contact dropdown on outside click
  useEffect(() => {
    if (!showContactDropdown) return;
    function handler(e: MouseEvent) {
      if (contactWrapperRef.current && !contactWrapperRef.current.contains(e.target as Node)) {
        setShowContactDropdown(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showContactDropdown]);

  function pickContactFromSuggestion(s: CustomerSuggestion, typed: string): string {
    // Pick the contact type that matches what the user searched by.
    const looksLikePhone = /^[+\d]/.test(typed.trim());
    if (looksLikePhone && s.phone) return s.phone;
    if (!looksLikePhone && s.email) return s.email;
    return s.email ?? s.phone ?? "";
  }

  function applyContactSuggestion(s: CustomerSuggestion) {
    const contact = pickContactFromSuggestion(s, customerContact);
    if (contact) onCustomerContactChange(contact);
    if (!nameEditedRef.current && s.name) onCustomerNameChange(s.name);
    setShowContactDropdown(false);
    setContactSuggestions([]);
    setCustomerLookupHint(
      s.email && s.phone
        ? `Existing customer — also on file: ${contact === s.email ? s.phone : s.email}`
        : "Existing customer found — fields auto-filled"
    );
  }

  function applyNameSuggestion(s: CustomerSuggestion) {
    onCustomerNameChange(s.name);
    const contact = s.email ?? s.phone ?? "";
    if (contact) onCustomerContactChange(contact);
    setShowNameDropdown(false);
    setNameSuggestions([]);
    if (contact) {
      setCustomerLookupHint(
        s.email && s.phone
          ? `Existing customer — also on file: ${s.email === contact ? s.phone : s.email}`
          : "Existing customer found — fields auto-filled"
      );
    }
  }

  function handleCustomerNameChange(value: string) {
    nameEditedRef.current = true;
    onCustomerNameChange(value);
  }

  function handleDueDateChange(value: string) {
    if (!value) {
      setDueDateError(null);
      onDueDateChange("");
      return;
    }
    const normalized = dateInputValue(value);
    const error = validateDueDate(normalized, previousDueDate);
    if (error) {
      setDueDateError(error);
      return;
    }
    setDueDateError(null);
    onDueDateChange(normalized);
  }

  return (
    <div className="space-y-4">
      {!hideOrderNumberField ? (
        <div>
          <Label htmlFor={`${idPrefix}-title`}>
            Order Title<span className="ml-0.5 text-red-500">*</span>
          </Label>
          <Input
            id={`${idPrefix}-title`}
            required
            readOnly={readOnly}
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="e.g. Mixed Print Order — ACME Corp"
            className={readOnly ? "bg-slate-50" : undefined}
          />
        </div>
      ) : null}

      {(!hidePriorityAndDueDateFields || !hideOwnerField) ? (
      <div className="space-y-3">
        <div
          className={cn(
            "grid grid-cols-1 gap-3",
            !hidePriorityAndDueDateFields && !hideOwnerField
              ? "sm:grid-cols-2"
              : ""
          )}
        >
          {!hidePriorityAndDueDateFields ? (
            <div>
              <Label htmlFor={`${idPrefix}-priority`}>Priority</Label>
              <Select
                id={`${idPrefix}-priority`}
                value={priority}
                disabled={readOnly}
                onChange={(e) => onPriorityChange(e.target.value)}
              >
                {PRIORITY_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {!hideOwnerField ? (
            <div>
              <Label htmlFor={`${idPrefix}-owner`}>Owner</Label>
              <Select
                id={`${idPrefix}-owner`}
                value={ownerId}
                disabled={readOnly}
                onChange={(e) => onOwnerIdChange(e.target.value)}
              >
                <option value="">— Unassigned —</option>
                {owners.length === 0 ? (
                  <option value="" disabled>
                    No owners available
                  </option>
                ) : null}
                {owners.map((owner) => (
                  <option key={owner.id} value={owner.id}>
                    {owner.name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>
        {!hidePriorityAndDueDateFields &&
        applicationEnabled &&
        onApplicationDaysChange ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Application
            </p>
            <ApplicationFields
              idPrefix={idPrefix}
              applicationDays={applicationDays}
              onApplicationDaysChange={onApplicationDaysChange}
              dueDate={normalizedDueDate}
              readOnly={readOnly}
            />
          </div>
        ) : null}
        {!hidePriorityAndDueDateFields ? (
          <DueDateFields
            idPrefix={idPrefix}
            mode={dueDateMode}
            onModeChange={(mode) => {
              setDueDateError(null);
              onDueDateModeChange?.(mode);
              if (mode === "after_approval") onDueDateChange("");
            }}
            dueDate={normalizedDueDate}
            onDueDateChange={handleDueDateChange}
            processingDays={dueProcessingDays}
            onProcessingDaysChange={(days) => {
              setDueDateError(null);
              onDueProcessingDaysChange?.(days);
            }}
            materializedDueDate={
              dueDateMode === "after_approval" ? normalizedDueDate || null : null
            }
            minDueDate={minDueDate}
            readOnly={readOnly || !onDueDateModeChange}
            error={dueDateError}
            required={dueDateRequired}
            hint={
              dueDateHint &&
              dueDateMode === "after_approval" &&
              !normalizedDueDate
                ? dueDateHint
                : null
            }
          />
        ) : null}
      </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-4">
        <div className="-mb-1 flex justify-end">
          <button
            type="button"
            onClick={() => setHideEmpty((v) => !v)}
            title={hideEmpty ? "Show all fields" : "Hide empty fields"}
            aria-label={hideEmpty ? "Show all fields" : "Hide empty fields"}
            aria-pressed={hideEmpty}
            className="-mr-1 -mt-1 rounded-md p-1.5 text-slate-400 transition-colors hover:bg-white hover:text-slate-700"
          >
            {hideEmpty ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
        </div>

        {!hidePrintCustomFields && useCascadingProductMaterials && productField && materialsField ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ProductMaterialsFields
              categoryField={categoryField}
              productField={productField}
              materialsField={materialsField}
              categoryValue={
                categoryField ? fieldValues[categoryField.id] : undefined
              }
              productValue={fieldValues[productField.id]}
              materialsValue={fieldValues[materialsField.id]}
              onCategoryChange={
                categoryField ? handleCategoryLinkedChange : undefined
              }
              onCategorySync={
                categoryField
                  ? (v) => onFieldValueChange(categoryField.id, v)
                  : undefined
              }
              inferCategoryFromProduct={
                categoryField && productField
                  ? (productName) => {
                      const fromLinks = categoryForProductFromLinks(
                        fieldLinks,
                        categoryField,
                        productField,
                        productName
                      );
                      // Prefer link label only when it matches a Category option.
                      if (
                        fromLinks &&
                        findMatchingOption(categoryField.options, fromLinks)
                      ) {
                        return fromLinks;
                      }
                      return categoryForProduct(
                        productName,
                        crmCatalog?.productsByCategory
                      );
                    }
                  : undefined
              }
              autoInferCategory={autoInferCategory}
              onProductChange={handleProductLinkedChange}
              onMaterialsChange={(v) =>
                handleLinkedFieldChange(materialsField.id, v)
              }
              productOptionsOverride={productOptionsOverride}
              categoryOptionsOverride={crmCatalog?.categories ?? null}
              materialOptionsOverride={materialOptionsOverride}
              productsByCategory={crmCatalog?.productsByCategory ?? null}
              readOnly={readOnly}
              hideEmpty={hideEmpty}
              optionsLoading={!crmCatalog && catalogStatus === "loading"}
              materialsLabel={
                catalogProduct
                  ? questionLabel(catalogProduct, "material")
                  : null
              }
            />
          </div>
        ) : null}

        {!hidePrintCustomFields && useCascadingProductMaterials ? (
          !crmCatalog && catalogStatus === "loading" ? (
            <p className="text-xs text-slate-500">Loading options…</p>
          ) : !crmCatalog && catalogStatus === "error" ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
              <span>
                Couldn&apos;t load this product&apos;s options from the CRM
                {catalogError ? ` (${catalogError})` : ""}. Saved values are
                kept.
              </span>
              <button
                type="button"
                onClick={retryCatalog}
                className="rounded border border-red-300 bg-white px-2 py-0.5 font-medium hover:bg-red-100"
              >
                Retry
              </button>
            </div>
          ) : productNotInCatalog || categoryNotInCatalog ? (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {productNotInCatalog
                ? `“${currentProductName}” is not in the CRM catalog — showing the Workflow option lists. Pick the matching catalog product to get its questions.`
                : `Category “${currentCategoryName}” is not in the CRM catalog — showing the Workflow product list.`}
            </p>
          ) : null
        ) : null}

        {hidePrintCustomFields ? printFieldsSlot : (
        <ProductSpecsSection
          hideRollKeys={showRollSection}
          specs={productSpecs}
          fieldOptions={productSpecFieldOptions}
          toggles={productToggles}
          customFieldNames={customFields.map((f) => f.name)}
          hideKeysCoveredByCustomFields={!hidePrintCustomFields}
          hideEmpty={hideEmpty}
          questions={productQuestions}
          sizeHint={{
            width: widthField ? fieldValues[widthField.id] : "",
            height: heightField ? fieldValues[heightField.id] : "",
          }}
          onChange={(key, value) => {
            onProductSpecChange?.(key, value);
            if (!isSetSizeKey(key) || readOnly) return;
            const parsed = parseSetSizeValue(value);
            if (!parsed) return;
            if (widthField) onFieldValueChange(widthField.id, parsed.width);
            if (heightField) onFieldValueChange(heightField.id, parsed.height);
          }}
          onToggle={onProductToggleChange}
        />
        )}

        {!hidePrintCustomFields && sizePrintFields.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {sizePrintFields.map((field) => renderPrintField(field))}
          </div>
        ) : null}

        {!hidePrintCustomFields && otherPrintFields.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {otherPrintFields.map((field) => renderPrintField(field))}
          </div>
        ) : null}

        {!hidePrintCustomFields && savedOnlyPrintFields.length > 0 ? (
          <div className="space-y-2 rounded-lg border border-dashed border-slate-300 p-3">
            <p className="text-xs font-medium text-slate-500">
              Saved values not used by this product (kept as-is)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {savedOnlyPrintFields.map((field) => renderPrintField(field))}
            </div>
          </div>
        ) : null}

        {orderQtyField ? (
          <OrderQtyField
            skus={skus}
            value={(fieldValues[orderQtyField.id] as number | null) ?? null}
            onChange={(v) => onFieldValueChange(orderQtyField.id, v)}
            readOnly={readOnly}
            label={orderFormFieldLabel(orderQtyField.name)}
          />
        ) : null}

        {showRollSection ? (
          <LabelsPerRollSection
            idPrefix={`${idPrefix}-roll`}
            specs={productSpecs}
            onChange={onRollValueChange}
            readOnly={readOnly}
            orderQty={skus.length > 0 ? sumSkuQty(skus) : null}
            staffEditedAt={
              typeof productSpecs?.roll_staff_edited_at === "string"
                ? productSpecs.roll_staff_edited_at
                : null
            }
          />
        ) : null}

        <SkuEditor
          freeText={skusText}
          onFreeTextChange={onSkusTextChange}
          value={skus}
          onChange={handleSkusChange}
          orderId={orderId}
          skuImagesBySkuId={skuImagesBySkuId}
          pendingImagesBySkuId={pendingImagesBySkuId}
          onPendingImagesChange={onPendingImagesChange}
          ensureSkuPersisted={ensureSkuPersisted}
          disabled={readOnly}
          staffEditedAt={skusStaffEditedAt}
        />
      </div>

      <div className="border-t border-slate-200" />

      {(!hideEmpty || designerId || designTask || !designerFieldReadOnly) ? (
      <div className="min-w-0 space-y-3 overflow-hidden rounded-xl border border-blue-100 bg-blue-50/50 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          For Designer
        </p>
        <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <Label htmlFor={`${idPrefix}-designer`}>
              Assigned designer
            </Label>
            <Select
              id={`${idPrefix}-designer`}
              value={designerId}
              disabled={designerFieldReadOnly}
              onChange={(e) => onDesignerIdChange(e.target.value)}
            >
              <option value="">
                {designers.length ? "Unassigned" : "No designers on team"}
              </option>
              {designers.map((d) => (
                <option key={d.id} value={d.id}>
                  {formatDesignerOptionLabel(d.name, d.load, d.skuCount)}
                </option>
              ))}
            </Select>
          </div>
          <div className="min-w-0">
            <Label htmlFor={`${idPrefix}-design-task`}>
              <span className="inline-flex items-center gap-1">
                {designerFolderUrl && /^https?:\/\//i.test(designerFolderUrl) ? (
                  <a
                    href={designerFolderUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={
                      designerFolderHasFiles
                        ? "text-emerald-700 underline hover:opacity-80"
                        : "text-[var(--primary)] underline hover:opacity-80"
                    }
                  >
                    Designer folder ↗
                  </a>
                ) : (
                  <span>Designer folder</span>
                )}
                <span
                  className="inline-flex cursor-help text-slate-400"
                  title="Project files to be used by the designer"
                >
                  <CircleHelp
                    className="h-3.5 w-3.5"
                    aria-hidden
                  />
                  <span className="sr-only">
                    Project files to be used by the designer
                  </span>
                </span>
              </span>
            </Label>
            <Input
              id={`${idPrefix}-design-task`}
              readOnly={readOnly}
              value={designTask}
              onChange={(e) => onDesignTaskChange(e.target.value)}
              placeholder="e.g. …/0269_Customer_1"
              title={
                designerFolderHasFiles
                  ? "Designer folder has files (not counting Final production)"
                  : undefined
              }
              className={cn(
                "min-w-0 max-w-full",
                readOnly ? "bg-slate-50" : undefined,
                designerFolderHasFiles &&
                  "border-green-400 bg-green-50 text-green-900 focus:border-green-500 focus:ring-green-500/30"
              )}
            />
          </div>
        </div>
      </div>
      ) : null}

      {showAudienceNotes &&
      onCustomerFacingNoteChange &&
      onDesignerNoteChange ? (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Notes
          </p>
          {showCustomerNote ? (
          <div>
            <Label htmlFor={`${idPrefix}-customer-note`}>Customer note</Label>
            <Textarea
              id={`${idPrefix}-customer-note`}
              readOnly={readOnly}
              value={customerFacingNote}
              onChange={(e) => onCustomerFacingNoteChange(e.target.value)}
              placeholder="Notes about / for the customer (staff only)…"
              className={cn(readOnly ? "bg-slate-50" : "bg-white")}
            />
          </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-designer-note`}>Designer note</Label>
            {visibleDesignerNotes.length > 0 ? (
              <div className="min-w-0 space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                <NoteHistoryList
                  entries={visibleDesignerNotes}
                  thread="designer"
                  controls={noteFlagControls}
                  hrClassName="border-slate-100"
                  metaClassName="text-slate-500"
                  textClassName="break-words text-slate-900"
                />
              </div>
            ) : null}
            <HiddenNotesToggle
              entries={hiddenDesignerNotes}
              thread="designer"
              controls={noteFlagControls}
              hrClassName="border-slate-100"
              metaClassName="text-slate-500"
              textClassName="break-words text-slate-900"
            />
            {!readOnly ? (
              <div>
                {visibleDesignerNotes.length > 0 ? (
                  <Label
                    htmlFor={`${idPrefix}-designer-note`}
                    className="mb-1.5 block"
                  >
                    Add new note
                  </Label>
                ) : null}
                <NoteMentionTextarea
                  id={`${idPrefix}-designer-note`}
                  value={designerNote}
                  onChange={onDesignerNoteChange}
                  placeholder="Notes for the designer… Type @ to mention a teammate."
                  className="bg-white"
                />
              </div>
            ) : null}
          </div>
          <p className="text-[11px] text-slate-400">
            The <span className="font-medium">Production notes</span> section
            below is what the floor sees on the Job Ticket.
          </p>
        </div>
      ) : null}

      {(!hideEmpty ||
        visibleProductionNotes.length > 0 ||
        productionNotes.trim() ||
        (artworkField && artworkValue) ||
        !readOnly) ? (
        <div className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
            For Production
          </p>

          {(!hideEmpty ||
            visibleProductionNotes.length > 0 ||
            productionNotes.trim() ||
            !readOnly) ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="h-4 w-4 shrink-0 text-orange-600"
                  aria-hidden
                />
                <p className="text-xs font-semibold uppercase tracking-wide text-orange-700">
                  Attention
                </p>
                <span className="text-[11px] font-normal text-orange-600/90">
                  Production notes
                </span>
              </div>

              {visibleProductionNotes.length > 0 ? (
                <NoteHistoryList
                  entries={visibleProductionNotes}
                  thread="production"
                  controls={noteFlagControls}
                  hrClassName="border-blue-200/80"
                  metaClassName="text-orange-800/70"
                  textClassName="break-all text-slate-900"
                />
              ) : null}

              <HiddenNotesToggle
                entries={hiddenProductionNotes}
                thread="production"
                controls={noteFlagControls}
                hrClassName="border-blue-200/80"
                metaClassName="text-orange-800/70"
                textClassName="break-all text-slate-900"
                toggleClassName="text-orange-800/70 hover:text-orange-900"
              />

              {!readOnly ? (
                <div>
                  <Label htmlFor={`${idPrefix}-production-notes`}>
                    {visibleProductionNotes.length > 0
                      ? "Add new note"
                      : "Note for production"}
                  </Label>
                  <NoteMentionTextarea
                    id={`${idPrefix}-production-notes`}
                    value={productionNotes}
                    onChange={onProductionNotesChange}
                    placeholder="Production notes for the Job Ticket… Type @ to mention a teammate."
                    className="border-blue-200 bg-white focus-visible:ring-blue-400"
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {artworkField && (!hideEmpty || artworkValue) ? (
            <div>
              <Label htmlFor={`${idPrefix}-artwork`}>
                {(() => {
                  const url = finalFolderUrl;
                  const label = orderFormFieldLabel(artworkField.name);
                  return (
                    <span className="inline-flex items-center gap-1">
                      {/^https?:\/\//i.test(url) ? (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={openArtworkFolder}
                          className="text-[var(--primary)] underline hover:opacity-80"
                        >
                          {label} ↗
                        </a>
                      ) : (
                        <span>
                          {label}
                          {artworkField.required ? (
                            <span className="ml-0.5 text-red-500">*</span>
                          ) : null}
                        </span>
                      )}
                      <span
                        className="inline-flex cursor-help text-slate-400"
                        title="Production-ready files"
                      >
                        <CircleHelp className="h-3.5 w-3.5" aria-hidden />
                        <span className="sr-only">Production-ready files</span>
                      </span>
                    </span>
                  );
                })()}
              </Label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={copyArtworkLink}
                  disabled={!finalFolderUrl}
                  className={cn(
                    "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                    finalProdHasFiles
                      ? "border-green-300 bg-green-50 text-green-800 hover:bg-green-100"
                      : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                  )}
                  title={
                    finalProdHasFiles
                      ? "Final production folder has files — copy GDrive link"
                      : "Copy Final production GDrive link"
                  }
                >
                  <Copy className="h-4 w-4" />
                  {artworkCopied ? "Copied" : "Copy Link"}
                </button>
                <Input
                  id={`${idPrefix}-artwork`}
                  readOnly={readOnly}
                  value={(fieldValues[artworkField.id] as string) ?? ""}
                  onChange={(e) =>
                    onFieldValueChange(artworkField.id, e.target.value)
                  }
                  placeholder="e.g. …/0269_Customer_1_FinalProd"
                  className={cn(
                    "min-w-0 flex-1 bg-white",
                    readOnly ? "bg-slate-50" : undefined
                  )}
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="min-w-0 space-y-3 overflow-hidden rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="flex items-center gap-2">
            <AlertTriangle
              className="h-4 w-4 shrink-0 text-amber-600"
              aria-hidden
            />
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
              Attention
            </p>
            <span className="text-[11px] font-normal text-amber-600/80">
              Internal notes
            </span>
          </div>

          {humanInternalNotes.length > 0 ? (
            <NoteHistoryList
              entries={humanInternalNotes}
              thread="internal"
              controls={noteFlagControls}
              hrClassName="border-amber-200/80"
              metaClassName="text-amber-800/70"
              textClassName="break-all text-amber-950"
            />
          ) : null}

          <HiddenNotesToggle
            entries={hiddenInternalNotes}
            thread="internal"
            controls={noteFlagControls}
            hrClassName="border-amber-200/80"
            metaClassName="text-amber-800/70"
            textClassName="break-all text-amber-950"
            toggleClassName="text-amber-800/70 hover:text-amber-900"
          />

          {autoInternalNotes.length > 0 ? (
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => setShowAutoNotes((v) => !v)}
                className="text-[11px] font-medium text-amber-800/70 hover:text-amber-900 hover:underline"
                aria-expanded={showAutoNotes}
              >
                {showAutoNotes ? "Hide" : "Show"} {autoInternalNotes.length} automatic
                {autoInternalNotes.length === 1 ? " note" : " notes"} (who placed the order)
              </button>
              {showAutoNotes ? (
                <div className="mt-1.5 opacity-80">
                  <NoteHistoryList
                    entries={autoInternalNotes}
                    thread="internal"
                    controls={noteFlagControls}
                    hrClassName="border-amber-200/80"
                    metaClassName="text-amber-800/70"
                    textClassName="break-all text-amber-950"
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {!readOnly ? (
            <div>
              <Label htmlFor={`${idPrefix}-internal-note`}>
                {visibleInternalNotes.length > 0
                  ? "Add new note"
                  : "Note"}
              </Label>
              <NoteMentionTextarea
                id={`${idPrefix}-internal-note`}
                value={internalNote}
                onChange={onInternalNoteChange}
                placeholder="Internal notes visible only to the team… Type @ to mention a teammate."
                className="border-amber-200 bg-white focus-visible:ring-amber-400"
              />
              <p className="mt-1.5 text-[11px] text-amber-700/80">
                Staff only — not sent to the customer. Save the order to keep the
                note.
              </p>
            </div>
          ) : null}
        </div>

      {!hideCustomerSection ? (
        <>
          <div className="border-t border-slate-200" />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* ── Name field with ghost-text autocomplete ── */}
            <div ref={nameWrapperRef} className="relative">
              <Label
                htmlFor={`${idPrefix}-customer-name`}
                className="inline-flex items-center gap-1.5"
              >
                <User className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                Customer Name<span className="ml-0.5 text-red-500">*</span>
              </Label>
              {(() => {
                const typed = customerName;
                const ghost = nameSuggestions[0]?.name ?? "";
                const ghostSuffix =
                  ghost.toLowerCase().startsWith(typed.toLowerCase()) && typed.length > 0
                    ? ghost.slice(typed.length)
                    : "";
                return ghostSuffix ? (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute bottom-0 left-0 right-0 flex items-center overflow-hidden rounded-md border border-transparent px-3 text-sm"
                    style={{ top: "calc(1.5rem + 2px)", height: "2.5rem" }}
                  >
                    <span className="invisible whitespace-pre font-[inherit]">{typed}</span>
                    <span className="text-slate-300">{ghostSuffix}</span>
                  </div>
                ) : null;
              })()}
              <Input
                ref={nameInputRef}
                id={`${idPrefix}-customer-name`}
                required
                readOnly={readOnly}
                value={customerName}
                onChange={(e) => handleCustomerNameChange(e.target.value)}
                onFocus={() => nameSuggestions.length > 0 && setShowNameDropdown(true)}
                onKeyDown={(e) => {
                  const ghost = nameSuggestions[0]?.name ?? "";
                  const ghostSuffix =
                    ghost.toLowerCase().startsWith(customerName.toLowerCase()) && customerName.length > 0
                      ? ghost.slice(customerName.length)
                      : "";
                  if ((e.key === "Tab" || e.key === "ArrowRight") && ghostSuffix) {
                    e.preventDefault();
                    applyNameSuggestion(nameSuggestions[0]);
                  } else if (e.key === "Escape") {
                    setShowNameDropdown(false);
                    setNameSuggestions([]);
                  }
                }}
                autoComplete="off"
                style={readOnly ? undefined : { background: "transparent" }}
                className={readOnly ? "bg-slate-50" : undefined}
              />
              {showNameDropdown && nameSuggestions.length > 1 ? (
                <ul className="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                  {nameSuggestions.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        onMouseDown={(e) => { e.preventDefault(); applyNameSuggestion(s); }}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-slate-50"
                      >
                        <User className="h-4 w-4 shrink-0 text-slate-400" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-800">{s.name}</p>
                          {(s.email ?? s.phone) ? (
                            <p className="truncate text-xs text-slate-400">{s.email ?? formatPhoneDisplay(s.phone)}</p>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {/* ── Contact field with ghost-text autocomplete ── */}
            <div ref={contactWrapperRef} className="relative">
              <Label
                htmlFor={`${idPrefix}-customer-contact`}
                className="inline-flex items-center gap-1.5"
              >
                <Contact className="h-3.5 w-3.5 text-slate-400" aria-hidden />
                Customer Contact<span className="ml-0.5 text-red-500">*</span>
              </Label>
              {(() => {
                const typed = customerContact;
                const ghost = contactSuggestions[0]
                  ? pickContactFromSuggestion(contactSuggestions[0], typed)
                  : "";
                const ghostSuffix =
                  ghost.toLowerCase().startsWith(typed.toLowerCase()) && typed.length > 0
                    ? ghost.slice(typed.length)
                    : "";
                return ghostSuffix ? (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute bottom-0 left-0 right-0 flex items-center overflow-hidden rounded-md border border-transparent px-3 text-sm"
                    style={{ top: "calc(1.5rem + 2px)", height: "2.5rem" }}
                  >
                    <span className="invisible whitespace-pre font-[inherit]">{typed}</span>
                    <span className="text-slate-300">{ghostSuffix}</span>
                  </div>
                ) : null;
              })()}
              {/* Type icon shown inside the input on the right */}
              {customerContact && !readOnly ? (
                <div className="pointer-events-none absolute right-2.5 flex items-center" style={{ top: "calc(1.5rem + 0.6rem)" }}>
                  {/^[+\d]/.test(customerContact.trim())
                    ? <Phone className="h-3.5 w-3.5 text-slate-300" />
                    : customerContact.includes("@")
                      ? <Mail className="h-3.5 w-3.5 text-slate-300" />
                      : null}
                </div>
              ) : null}
              <Input
                ref={contactInputRef}
                id={`${idPrefix}-customer-contact`}
                required
                readOnly={readOnly}
                value={customerContact}
                onChange={(e) => onCustomerContactChange(e.target.value)}
                onFocus={() => contactSuggestions.length > 0 && setShowContactDropdown(true)}
                onKeyDown={(e) => {
                  const ghost = contactSuggestions[0]
                    ? pickContactFromSuggestion(contactSuggestions[0], customerContact)
                    : "";
                  const ghostSuffix =
                    ghost.toLowerCase().startsWith(customerContact.toLowerCase()) && customerContact.length > 0
                      ? ghost.slice(customerContact.length)
                      : "";
                  if ((e.key === "Tab" || e.key === "ArrowRight") && ghostSuffix) {
                    e.preventDefault();
                    applyContactSuggestion(contactSuggestions[0]);
                  } else if (e.key === "Escape") {
                    setShowContactDropdown(false);
                    setContactSuggestions([]);
                  }
                }}
                placeholder="Email or phone"
                autoComplete="off"
                style={readOnly ? undefined : { background: "transparent" }}
                className={cn(readOnly ? "bg-slate-50" : undefined, customerContact && !readOnly ? "pr-8" : undefined)}
              />
              {customerLookupHint ? (
                <p className="mt-1 text-xs text-emerald-600">{customerLookupHint}</p>
              ) : null}
              {showContactDropdown && contactSuggestions.length > 1 ? (
                <ul className="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                  {contactSuggestions.map((s) => {
                    const contactToShow = pickContactFromSuggestion(s, customerContact);
                    const isPhone = contactToShow === s.phone;
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          onMouseDown={(e) => { e.preventDefault(); applyContactSuggestion(s); }}
                          className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-slate-50"
                        >
                          {isPhone
                            ? <Phone className="h-4 w-4 shrink-0 text-slate-400" />
                            : <Mail className="h-4 w-4 shrink-0 text-slate-400" />}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-slate-800">{s.name}</p>
                            <p className="truncate text-xs text-slate-400">{contactToShow}</p>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
