import { useSyncExternalStore } from "react";

import { FRAME_SLACK_MS, FULL_FRAME_MS } from "./mascot-motion";

export type MascotFrame = (now: number) => number;

export interface MascotTicket {
  wake(by?: number): void;
  remove(): void;
}

export interface VisibilityWatch {
  observe(element: Element): void;
  unobserve(element: Element): void;
}

export interface ClockEnvironment {
  now(): number;
  requestFrame(callback: (now: number) => void): number;
  cancelFrame(handle: number): void;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  watchVisibility(onChange: (changes: Array<{ target: Element; isIntersecting: boolean }>) => void): VisibilityWatch | null;
  documentHidden(): boolean;
  onDocumentVisibility(listener: () => void): void;
}

export interface MascotClock {
  add(frame: MascotFrame, element?: Element | null): MascotTicket;
  pending(): number;
}

interface Entry {
  frame: MascotFrame;
  due: number;
  onScreen: boolean;
}

const TIMER_LEAD_MS = 1;

export function createMascotClock(env: ClockEnvironment): MascotClock {
  const entries = new Set<Entry>();
  const byElement = new Map<Element, Set<Entry>>();
  let frameHandle: number | null = null;
  let timerHandle: unknown = null;
  let hidden = false;
  let watch: VisibilityWatch | null | undefined;

  const schedule = () => {
    if (timerHandle !== null) {
      env.clearTimer(timerHandle);
      timerHandle = null;
    }
    let next = Infinity;
    for (const entry of entries) if (entry.onScreen && entry.due < next) next = entry.due;
    if (hidden || next === Infinity) {
      if (frameHandle !== null) env.cancelFrame(frameHandle);
      frameHandle = null;
      return;
    }
    if (frameHandle !== null) return;
    const wait = next - env.now() - FRAME_SLACK_MS;
    if (wait <= FULL_FRAME_MS) {
      frameHandle = env.requestFrame(run);
      return;
    }
    timerHandle = env.setTimer(() => {
      timerHandle = null;
      if (frameHandle === null && !hidden && entries.size) frameHandle = env.requestFrame(run);
    }, wait - TIMER_LEAD_MS);
  };

  const draw = (entry: Entry, now: number) => {
    let due = Infinity;
    try {
      due = entry.frame(now);
    } finally {
      entry.due = due;
    }
  };

  const run = (now: number) => {
    frameHandle = null;
    try {
      for (const entry of entries) if (entry.onScreen && entry.due <= now + FRAME_SLACK_MS) draw(entry, now);
    } finally {
      schedule();
    }
  };

  const start = () => {
    hidden = env.documentHidden();
    env.onDocumentVisibility(() => {
      hidden = env.documentHidden();
      if (!hidden) return schedule();
      if (frameHandle !== null) env.cancelFrame(frameHandle);
      if (timerHandle !== null) env.clearTimer(timerHandle);
      frameHandle = null;
      timerHandle = null;
    });
    watch = env.watchVisibility((changes) => {
      for (const change of changes) {
        const group = byElement.get(change.target);
        if (group) for (const entry of group) entry.onScreen = change.isIntersecting;
      }
      schedule();
    });
  };

  return {
    add(frame, element) {
      if (watch === undefined) start();
      const entry: Entry = { frame, due: -Infinity, onScreen: true };
      entries.add(entry);
      if (element && watch) {
        const group = byElement.get(element);
        if (group) {
          entry.onScreen = group.values().next().value?.onScreen ?? true;
          group.add(entry);
        } else {
          byElement.set(element, new Set([entry]));
          watch.observe(element);
        }
      }
      schedule();
      return {
        wake(by = -Infinity) {
          if (!entries.has(entry)) return;
          entry.due = Math.min(entry.due, by);
          schedule();
        },
        remove() {
          entries.delete(entry);
          if (element) {
            const group = byElement.get(element);
            group?.delete(entry);
            if (group?.size === 0) {
              byElement.delete(element);
              watch?.unobserve(element);
            }
          }
          schedule();
        },
      };
    },
    pending() {
      let count = 0;
      for (const entry of entries) if (entry.onScreen && entry.due !== Infinity) count++;
      return count;
    },
  };
}

function browserEnvironment(): ClockEnvironment {
  return {
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    watchVisibility: (onChange) => typeof IntersectionObserver === "function"
      ? new IntersectionObserver(onChange, { rootMargin: "64px" })
      : null,
    documentHidden: () => document.visibilityState === "hidden",
    onDocumentVisibility: (listener) => document.addEventListener("visibilitychange", listener),
  };
}

let shared: MascotClock | undefined;

export function mascotClock(): MascotClock {
  shared ??= createMascotClock(browserEnvironment());
  return shared;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = globalThis.window?.matchMedia?.(REDUCED_MOTION);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

const readReducedMotion = () => globalThis.window?.matchMedia?.(REDUCED_MOTION).matches ?? false;

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false);
}
