"use client";

import { useCallback, type ReactNode, type SyntheticEvent } from "react";

/**
 * Prepress: art files, folders and file links stay locked until Start (Hayk 2026-12-10 — same rule as Pulse).
 * While `locked`, every thumbnail, file/folder link, preview and download inside the card is dimmed and every way of
 * opening it (click, middle-click, right-click, drag) is blocked. Hover says "You need to start the job to get access".
 * Links inside Workflow itself (other cards, pages) still work.
 */
const FILE_SELECTOR = [
  'a[href^="http"]',
  'a[href^="/api/"]',
  "a[download]",
  "img",
  "iframe",
  "video",
  "canvas",
  "button:has(img)",
].join(",");

export const PREPRESS_FILES_LOCKED_MESSAGE = "You need to start the job to get access";

function hit(e: SyntheticEvent): Element | null {
  const t = e.target;
  return t instanceof Element ? t.closest(FILE_SELECTOR) : null;
}

export function PrepressFilesLock({ locked, children }: { locked: boolean; children: ReactNode }) {
  const block = useCallback(
    (e: SyntheticEvent) => {
      if (!locked || !hit(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    [locked]
  );
  const tip = useCallback(
    (e: SyntheticEvent) => {
      if (!locked) return;
      const el = hit(e);
      if (el instanceof HTMLElement && el.title !== PREPRESS_FILES_LOCKED_MESSAGE) el.title = PREPRESS_FILES_LOCKED_MESSAGE;
    },
    [locked]
  );
  return (
    <div
      className={locked ? "wf-prepress-files-locked" : undefined}
      onClickCapture={block}
      onAuxClickCapture={block}
      onContextMenuCapture={block}
      onDragStartCapture={block}
      onMouseOverCapture={tip}
    >
      {locked ? (
        <style>{`
          .wf-prepress-files-locked :is(${FILE_SELECTOR}) { opacity: .45; filter: grayscale(1); cursor: not-allowed !important; }
          .wf-prepress-files-locked iframe { pointer-events: none; }
        `}</style>
      ) : null}
      {locked ? (
        <p className="mb-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800">
          🔒 Files are locked — press Start on this job to open or download them.
        </p>
      ) : null}
      {children}
    </div>
  );
}
