"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Layers, Maximize2, X } from "lucide-react";
import {
  isPdfArtworkLayer,
  isPdfCutLineLayer,
  isPdfWhiteInkLayer,
  isUnnamedPdfLayer,
} from "@/lib/pdf-ocg";
import {
  respondLayerPreviewUrl,
  type RespondLayerPreview,
} from "@/lib/approval-layer-preview-paths";
import { OnRollPreview } from "@/components/respond/on-roll-preview";
import type { RollDirectionValue } from "@/lib/roll-direction";
import { downloadFlattenedProof } from "@/lib/proof-download";
import { cn } from "@/lib/utils";

type LayerPic = {
  id: string;
  name: string;
  layer: string;
};

/**
 * Build the lookup key matching what respond-proof.tsx writes into
 * preSignedLayerUrls: `${fileId}|${rev}|${page}|${layer}`.
 */
function preSignKey(
  preview: RespondLayerPreview,
  layer: string
): string {
  return `${preview.fileId}|${preview.rev}|${preview.page}|${layer}`;
}

export function ProofLayerImages({
  token,
  orderId,
  preview,
  fileName,
  rollDirection = null,
  labelWidthIn = null,
  labelHeightIn = null,
  preSignedLayerUrls,
  onReady,
}: {
  token: string;
  orderId: string;
  preview: RespondLayerPreview;
  fileName: string;
  rollDirection?: RollDirectionValue | null;
  labelWidthIn?: number | null;
  labelHeightIn?: number | null;
  /** Pre-signed Supabase URLs keyed by `${fileId}|${rev}|${page}|${layer}`. */
  preSignedLayerUrls?: Record<string, string>;
  onReady?: () => void;
}) {
  // Layers whose stored picture is 100% transparent on this page. PDFs keep
  // the names of layers deleted in an earlier save (order 16037 "Edition
  // number"); proofs built before the server-side check still list them.
  const [blankIds, setBlankIds] = useState<Set<string>>(() => new Set());
  const allNamedIds = preview.layers
    .filter((layer) => !isUnnamedPdfLayer(layer.name))
    .map((layer) => layer.id)
    .join("|");
  useEffect(() => {
    setBlankIds(new Set());
    const ids = allNamedIds ? allNamedIds.split("|") : [];
    if (ids.length < 2) return;
    let cancelled = false;
    void Promise.all(
      ids.map(async (id) =>
        (await isLayerPictureBlank(
          preSignedLayerUrls?.[preSignKey(preview, id)] ??
            respondLayerPreviewUrl(token, orderId, preview, id)
        ))
          ? id
          : null
      )
    ).then((found) => {
      if (cancelled) return;
      const blank = found.filter((id): id is string => Boolean(id));
      // Never hide every layer.
      if (blank.length > 0 && blank.length < ids.length) {
        setBlankIds(new Set(blank));
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview.fileId, preview.page, preview.rev, allNamedIds, token, orderId]);

  // Order plates for display: Artwork/design first, then effects (UV, foil,
  // white…), dieline last. Applies to both the checkboxes and the tiles.
  const namedLayers = useMemo(() => {
    const rank = (name: string) =>
      isPdfArtworkLayer(name) ? 0 : isPdfCutLineLayer(name) ? 2 : 1;
    return preview.layers
      .filter((layer) => !isUnnamedPdfLayer(layer.name))
      .filter((layer) => !blankIds.has(layer.id))
      .slice()
      .sort((a, b) => rank(a.name) - rank(b.name));
  }, [preview.layers, blankIds]);
  // Default-visible layers: the visible design + finishes, but NOT the dieline
  // and NOT the white-ink underprint (which pdf.js paints as a green mess). Both
  // stay toggleable.
  const printLayerIds = useMemo(
    () =>
      namedLayers
        .filter(
          (layer) =>
            !isPdfCutLineLayer(layer.name) && !isPdfWhiteInkLayer(layer.name)
        )
        .map((layer) => layer.id),
    [namedLayers]
  );
  const [visibleIds, setVisibleIds] = useState<Set<string>>(
    () => new Set(printLayerIds)
  );
  const [stackOpen, setStackOpen] = useState(false);
  const [sideBySide, setSideBySide] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    setVisibleIds(new Set(printLayerIds));
  }, [preview.fileId, preview.page, preview.rev, printLayerIds.join("|")]);

  useEffect(() => {
    onReady?.();
  }, [preview.fileId, preview.page, preview.rev]);

  // ALL named layers, every one always rendered (never filtered by visibility).
  // Visibility is toggled with CSS below so the images stay mounted — that's
  // what makes toggling instant and reliable instead of reloading each click.
  const pics = useMemo<LayerPic[]>(() => {
    if (namedLayers.length === 0) {
      return [{ id: "composite", name: "Proof", layer: "composite" }];
    }
    return namedLayers
      // Cut/dieline layers render LAST so they sit on top of the print art —
      // otherwise the artwork (which bleeds to the trim edge) covers the thin
      // cut line and the dieline looks like it disappeared.
      .slice()
      .sort(
        (a, b) =>
          Number(isPdfCutLineLayer(a.name)) - Number(isPdfCutLineLayer(b.name))
      )
      .map((layer) => ({
        id: layer.id,
        name: layer.name,
        layer: layer.id,
      }));
  }, [namedLayers]);

  const allOn =
    namedLayers.length > 0 &&
    namedLayers.every((layer) => visibleIds.has(layer.id));
  const anyVisible =
    namedLayers.length === 0 ||
    namedLayers.some((layer) => visibleIds.has(layer.id));
  // Composite (single flattened image) only for pages with NO named layers.
  // With layers, we always render base + per-layer stack so toggling one layer
  // never blanks the whole proof via a composite<->stack mode switch.
  const useComposite = namedLayers.length === 0;

  function setAllLayers(on: boolean) {
    setVisibleIds(on ? new Set(namedLayers.map((layer) => layer.id)) : new Set());
  }

  function toggleLayer(id: string) {
    setVisibleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function layerSrc(layer: string) {
    return (
      preSignedLayerUrls?.[preSignKey(preview, layer)] ??
      respondLayerPreviewUrl(token, orderId, preview, layer)
    );
  }

  const compositeSrc = layerSrc("composite");
  const baseSrc = layerSrc("base");
  const isVisible = (layer: string) => visibleIds.has(layer);

  // Flattens exactly what's currently checked below — the old download just
  // linked the server's fully-flattened "composite" image, which always
  // included every layer (e.g. White) even when it was unchecked on screen.
  async function downloadProof(name: string) {
    setDownloadError(null);
    setDownloading(true);
    try {
      await downloadFlattenedProof(token, orderId, preview, visibleIds, name);
    } catch {
      setDownloadError("Couldn't prepare that download — try again.");
    } finally {
      setDownloading(false);
    }
  }

  const stack = (
    <ProofLayerStack
      useComposite={useComposite}
      compositeSrc={compositeSrc}
      baseSrc={baseSrc}
      pics={pics}
      isVisible={isVisible}
      srcFor={layerSrc}
      className="max-h-[22rem]"
    />
  );

  return (
    <div className="flex min-h-[16rem] flex-col overflow-hidden rounded-md border border-slate-200 bg-white">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
        <span className="min-w-0 truncate text-sm font-medium text-slate-600">
          {fileName}
          {preview.page ? ` · page ${preview.page}` : ""}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={downloading}
            className="inline-flex shrink-0 items-center gap-1.5 rounded p-1.5 text-slate-400 hover:bg-slate-50 hover:text-slate-700 disabled:opacity-50"
            title="Download this proof image (matches what's checked below)"
            onClick={() => void downloadProof(fileName || "proof")}
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="rounded p-1.5 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
            title="Large view"
            onClick={() => setStackOpen(true)}
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {namedLayers.length > 0 ? (
        <div className="flex flex-col gap-2 border-b border-slate-100 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSideBySide((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-blue-300 bg-blue-50 px-3.5 py-2 text-sm font-bold text-blue-700 shadow-sm hover:bg-blue-100"
            >
              <Layers className="h-4 w-4" aria-hidden />
              {sideBySide ? "Switch to stacked view" : "Switch to side by side"}
            </button>
          </div>
          {!sideBySide ? (
            <>
              <p className="flex items-start gap-1.5 text-xs text-slate-600">
                <Layers className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" aria-hidden />
                <span>
                  This SKU is one PDF page. SEE LAYERS stacks print plates on
                  the same proof — they are not separate pictures.
                </span>
              </p>
              <div
                className="flex flex-wrap items-center gap-x-3 gap-y-2"
                role="group"
                aria-label="Print layers"
              >
                <span className="animate-see-layers inline-flex shrink-0 items-center gap-1 text-xs font-semibold uppercase tracking-wide">
                  SEE LAYERS
                  <Layers className="h-3.5 w-3.5" aria-hidden />
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={(e) => setAllLayers(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  <span>ALL</span>
                </label>
                {namedLayers.map((layer) => {
                  const on = visibleIds.has(layer.id);
                  return (
                    <label
                      key={layer.id}
                      className="inline-flex max-w-[12rem] cursor-pointer items-center gap-1.5 text-sm font-medium text-slate-700"
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggleLayer(layer.id)}
                        className="h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span className="truncate">{layer.name}</span>
                    </label>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
      {downloadError ? (
        <p className="border-b border-slate-100 px-3 py-1.5 text-xs text-red-600">
          {downloadError}
        </p>
      ) : null}

      {sideBySide && namedLayers.length > 0 ? (
        <div className="grid gap-3 p-2 sm:gap-4 sm:p-4 [grid-template-columns:repeat(auto-fill,minmax(min(20rem,100%),1fr))]">
          {pics.map((pic) => (
            <div key={pic.id} className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-center text-xs font-semibold uppercase tracking-wide text-slate-600">
                {pic.name}
              </span>
              <div className="flex items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-white p-2">
                <ProofLayerStack
                  useComposite={false}
                  compositeSrc={compositeSrc}
                  baseSrc={baseSrc}
                  pics={pics}
                  isVisible={(l) => l === pic.layer}
                  srcFor={layerSrc}
                  className="max-h-[28rem] max-w-full"
                />
              </div>
            </div>
          ))}
          {rollDirection ? (
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-center text-xs font-semibold uppercase tracking-wide text-slate-600">
                On Roll
              </span>
              <div className="flex items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-white p-2">
                <OnRollPreview
                  compact
                  baseSrc={baseSrc}
                  layers={pics.map((pic) => ({
                    src: layerSrc(pic.layer),
                    visible: isVisible(pic.layer),
                  }))}
                  direction={rollDirection}
                  labelWidthIn={labelWidthIn}
                  labelHeightIn={labelHeightIn}
                  className="max-h-[28rem] max-w-full"
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : !anyVisible ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500">
          Turn on a layer to preview this SKU.
        </p>
      ) : (
        <div className="p-4">
          <button
            type="button"
            onClick={() => setStackOpen(true)}
            className="mx-auto flex w-full items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-[linear-gradient(45deg,#e5e7eb_25%,transparent_25%,transparent_75%,#e5e7eb_75%),linear-gradient(45deg,#e5e7eb_25%,transparent_25%,transparent_75%,#e5e7eb_75%)] bg-[length:16px_16px] bg-[position:0_0,8px_8px] bg-white"
            title="Open large view"
          >
            {stack}
          </button>
        </div>
      )}

      {stackOpen && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-[80] flex flex-col bg-white">
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2">
                <span className="truncate text-sm font-medium text-slate-700">
                  {useComposite
                    ? "Proof"
                    : pics
                        .filter((p) => isVisible(p.layer))
                        .map((p) => p.name)
                        .join(" + ") || "Proof"}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={downloading}
                    className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                    title="Download this proof image"
                    onClick={() => void downloadProof(fileName || "proof")}
                  >
                    <Download className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1 text-slate-500 hover:bg-slate-100"
                    onClick={() => setStackOpen(false)}
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-50 p-6">
                <ProofLayerStack
                  useComposite={useComposite}
                  compositeSrc={compositeSrc}
                  baseSrc={baseSrc}
                  pics={pics}
                  isVisible={isVisible}
                  srcFor={layerSrc}
                  className="max-h-full max-w-full"
                />
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

function ProofLayerStack({
  useComposite,
  compositeSrc,
  baseSrc,
  pics,
  isVisible,
  srcFor,
  className,
}: {
  useComposite: boolean;
  compositeSrc: string;
  baseSrc: string;
  pics: LayerPic[];
  isVisible: (layer: string) => boolean;
  srcFor: (layer: string) => string;
  className?: string;
}) {
  if (useComposite) {
    return (
      <img
        src={compositeSrc}
        alt="Proof"
        className={cn("mx-auto w-auto object-contain", className)}
        draggable={false}
      />
    );
  }

  // Base (always-on artwork) sizes the container and always shows. Every named
  // layer is stacked on top and ALWAYS mounted — visibility is flipped with CSS
  // so toggling a checkbox is instant and never reloads or blanks the others.
  return (
    <div
      className={cn(
        "relative mx-auto inline-block w-auto bg-white",
        className
      )}
    >
      <img
        src={baseSrc}
        alt=""
        aria-hidden
        className={cn("relative block w-auto object-contain", className)}
        draggable={false}
      />
      {pics.map((pic) => (
        <img
          key={pic.id}
          src={srcFor(pic.layer)}
          alt={pic.name}
          className={cn(
            "absolute inset-0 h-full w-full object-contain",
            className
          )}
          style={{ visibility: isVisible(pic.layer) ? "visible" : "hidden" }}
          draggable={false}
        />
      ))}
    </div>
  );
}

/**
 * True only when the layer picture loads and every pixel is fully transparent.
 * Any error (network, CORS, decode) → false, so a layer is never hidden by
 * mistake.
 */
async function isLayerPictureBlank(src: string): Promise<boolean> {
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("load"));
      img.src = src;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return false;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}
