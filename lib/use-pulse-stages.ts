"use client";

import { useSyncExternalStore } from "react";
import type { PulseStage } from "@/lib/pulse-stage";

/**
 * One shared Pulse-stage map for every card on the page (one request per
 * minute, not one per card). See app/api/board/pulse-stages.
 */
let stages: Record<string, PulseStage> = {};
let timer: ReturnType<typeof setInterval> | null = null;
let inflight = false;
const listeners = new Set<() => void>();

async function load() {
  if (inflight) return;
  inflight = true;
  try {
    const res = await fetch("/api/board/pulse-stages", { cache: "no-store" });
    if (!res.ok) return;
    const json = (await res.json()) as { stages?: Record<string, PulseStage> };
    stages = json.stages ?? {};
    for (const l of listeners) l();
  } catch {
    // Pulse unavailable — tags simply don't show.
  } finally {
    inflight = false;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    void load();
    timer = setInterval(() => void load(), 60_000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const empty: Record<string, PulseStage> = {};

export function usePulseStage(cardTitle: string | null | undefined): PulseStage | null {
  const map = useSyncExternalStore(subscribe, () => stages, () => empty);
  const key = String(cardTitle ?? "").trim();
  return key ? map[key] ?? null : null;
}
