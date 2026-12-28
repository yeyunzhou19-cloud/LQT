import { LINGQITU_COLOR_NAMES, type LingqituColor } from "./wire.ts";

export const BOT_COLOR_FILL = {
  green: "#009957",
  blue: "#377FE6",
  red: "#D94B52",
  orange: "#E78531",
  purple: "#8057C8",
  cyan: "#0EA5C6",
  pink: "#D84F8B",
  yellow: "#D8A729",
  teal: "#01A492",
  coral: "#E5634E",
  silver: "#A8ADB4",
  chrome: "#B3BAC4",
} as const satisfies Record<LingqituColor, string>;

export const STARTER_DOT_COLORS: readonly LingqituColor[] = LINGQITU_COLOR_NAMES.filter((color) => color !== "silver" && color !== "chrome");

const BODY_COLOR = /^#[0-9A-Fa-f]{6}$/;

export type BotBodyColor = `#${string}`;

export function isBotBodyColor(value: unknown): value is BotBodyColor {
  return typeof value === "string" && BODY_COLOR.test(value);
}

export function botBodyFill(bot: { color: LingqituColor; bodyColor?: string | null }): string {
  return isBotBodyColor(bot.bodyColor) ? bot.bodyColor.toUpperCase() : BOT_COLOR_FILL[bot.color];
}

function hexDistance(a: string, b: string): number {
  const parse = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  return Math.hypot(ar! - br!, ag! - bg!, ab! - bb!);
}

function hslHex(hue: number, saturation: number, lightness: number): BotBodyColor {
  const sat = saturation / 100;
  const light = lightness / 100;
  const chroma = (1 - Math.abs(2 * light - 1)) * sat;
  const piece = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const match = light - chroma / 2;
  const [r, g, b] = hue < 60 ? [chroma, piece, 0]
    : hue < 120 ? [piece, chroma, 0]
    : hue < 180 ? [0, chroma, piece]
    : hue < 240 ? [0, piece, chroma]
    : hue < 300 ? [piece, 0, chroma]
    : [chroma, 0, piece];
  return `#${[r, g, b].map((channel) => Math.round((channel + match) * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}` as BotBodyColor;
}

function nextDistinctFill(worn: ReadonlySet<string>): BotBodyColor {
  for (let step = 0; step < 360; step += 1) {
    const candidate = hslHex((step * 137.508) % 360, 62, 46);
    if ([...worn].every((fill) => hexDistance(fill, candidate) >= 28)) return candidate;
  }
  for (let step = 0; step < 360; step += 1) {
    const candidate = hslHex(step, 70, 42);
    if (![...worn].includes(candidate)) return candidate;
  }
  return "#3D5A80";
}

export function uniqueDotLook(
  bots: ReadonlyArray<{ color: LingqituColor; bodyColor?: string | null }>,
  random: () => number = Math.random,
): { color: LingqituColor; bodyColor?: BotBodyColor } {
  const worn = new Set(bots.map((bot) => botBodyFill(bot).toUpperCase()));
  const unused = STARTER_DOT_COLORS.filter((color) => !worn.has(BOT_COLOR_FILL[color].toUpperCase()));
  if (unused.length) {
    return { color: unused[Math.min(unused.length - 1, Math.floor(random() * unused.length))]! };
  }
  const color = STARTER_DOT_COLORS[Math.min(STARTER_DOT_COLORS.length - 1, Math.floor(random() * STARTER_DOT_COLORS.length))]!;
  return { color, bodyColor: nextDistinctFill(worn) };
}
