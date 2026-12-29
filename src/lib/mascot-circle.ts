import { LINGQITU_COLOR_NAMES, type LingqituColor } from "../../shared/wire";
import { LINGQITU_COLORS } from "./mascot";

export const PRODUCT_FACE_INK = "#2A2433";
export const PRODUCT_FACE_PLATE = "#ffffff";
export const PRODUCT_CHEEK = "#F4A8B8";

const STORE_KEY = "lingqitu.mascotCircle.v1";
const TEMPLATE_STORE_KEY = "lingqitu.mascotCircle.templates.v1";

export type CircleSubject = { id: string; color?: string | null };

export function namedCircleHex(color: string | null | undefined): string {
  if (color && color in LINGQITU_COLORS) return LINGQITU_COLORS[color as LingqituColor].toLowerCase();
  if (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
  return LINGQITU_COLORS.purple.toLowerCase();
}

export function circleGradient(hex: string): [string, string, string] {
  return [mix(hex, "#ffffff", 0.18), hex, mix(hex, "#000000", 0.16)];
}

function mix(hex: string, toward: string, t: number): string {
  const a = Number.parseInt(hex.slice(1), 16);
  const b = Number.parseInt(toward.slice(1), 16);
  const channel = (shift: number) => {
    const va = (a >> shift) & 0xff;
    const vb = (b >> shift) & 0xff;
    return Math.round(va + (vb - va) * t);
  };
  return `#${[channel(16), channel(8), channel(0)].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (lig - a * Math.max(Math.min(k - 3, 9 - k, 1), -1)));
  };
  return `#${[f(0), f(8), f(4)].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
}

function generatedHex(id: string, salt: number): string {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const hue = (Math.abs(hash) + salt * 47) % 360;
  return hslToHex(hue, 64, 46);
}

function nextFree(used: Set<string>, id: string): string {
  for (const name of LINGQITU_COLOR_NAMES) {
    const hex = LINGQITU_COLORS[name].toLowerCase();
    if (!used.has(hex)) return hex;
  }
  for (let salt = 0; salt < 720; salt += 1) {
    const hex = generatedHex(id, salt);
    if (!used.has(hex)) return hex;
  }
  return generatedHex(id, used.size + 1);
}

export function assignUniqueCircles(
  items: ReadonlyArray<CircleSubject>,
  stored: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const used = new Set<string>();
  const assigned: Record<string, string> = {};
  const ordered = [...items].sort((a, b) => a.id.localeCompare(b.id));

  for (const item of ordered) {
    const previous = stored[item.id]?.toLowerCase();
    if (previous && /^#[0-9a-f]{6}$/.test(previous) && !used.has(previous)) {
      used.add(previous);
      assigned[item.id] = previous;
    }
  }
  for (const item of ordered) {
    if (assigned[item.id]) continue;
    const preferred = namedCircleHex(item.color);
    if (!used.has(preferred)) {
      used.add(preferred);
      assigned[item.id] = preferred;
    }
  }
  for (const item of ordered) {
    if (assigned[item.id]) continue;
    const hex = nextFree(used, item.id);
    used.add(hex);
    assigned[item.id] = hex;
  }
  return assigned;
}

export function uniqueCircleColors(items: ReadonlyArray<CircleSubject>): Record<string, string> {
  return assignUniqueCircles(items);
}

function readStore(key: string): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

function writeStore(key: string, next: Record<string, string>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(next));
  } catch {
    // Private mode can refuse storage; the in-memory assignment still stays unique for this session.
  }
}

export function readStoredCircles(): Record<string, string> {
  return readStore(STORE_KEY);
}

export function writeStoredCircles(next: Record<string, string>): void {
  writeStore(STORE_KEY, next);
}

export function botCircleColors(bots: ReadonlyArray<CircleSubject>): Record<string, string> {
  const stored = readStoredCircles();
  const live = Object.fromEntries(bots.map((bot) => [bot.id, bot]));
  const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => id in live));
  return assignUniqueCircles(bots, kept);
}

export function persistBotCircleColors(bots: ReadonlyArray<CircleSubject>): Record<string, string> {
  const assigned = botCircleColors(bots);
  writeStoredCircles(assigned);
  return assigned;
}

export function templateCircleColors(items: ReadonlyArray<CircleSubject>): Record<string, string> {
  const stored = readStore(TEMPLATE_STORE_KEY);
  const live = Object.fromEntries(items.map((item) => [item.id, item]));
  const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => id in live));
  return assignUniqueCircles(items, kept);
}

export function persistTemplateCircleColors(items: ReadonlyArray<CircleSubject>): Record<string, string> {
  const assigned = templateCircleColors(items);
  writeStore(TEMPLATE_STORE_KEY, assigned);
  return assigned;
}

export function circleFor(id: string, items: ReadonlyArray<CircleSubject>, stored?: Readonly<Record<string, string>>): string {
  return assignUniqueCircles(items, stored)[id] ?? namedCircleHex(items.find((item) => item.id === id)?.color);
}

let roster: CircleSubject[] = [];
const rosterListeners = new Set<() => void>();

function sameRoster(next: ReadonlyArray<CircleSubject>): boolean {
  return next.length === roster.length && next.every((bot, index) => bot.id === roster[index]?.id && bot.color === roster[index]?.color);
}

export function publishCircleRoster(bots: ReadonlyArray<CircleSubject>): void {
  const next = bots.map((bot) => ({ id: bot.id, color: bot.color }));
  if (sameRoster(next)) return;
  roster = next;
}

export function notifyCircleRoster(): void {
  for (const listener of rosterListeners) listener();
}

export function subscribeCircleRoster(listener: () => void): () => void {
  rosterListeners.add(listener);
  return () => {
    rosterListeners.delete(listener);
  };
}

export function circleRoster(): ReadonlyArray<CircleSubject> {
  return roster;
}
