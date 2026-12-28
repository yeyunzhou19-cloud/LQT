import { DEFAULT_MASCOT_BODY, type MascotBodyId } from "../shared/mascot-bodies.ts";
import { STARTER_DOT_COLORS, uniqueDotLook } from "../shared/bot-color.ts";
import { type LingqituColor } from "../shared/wire.ts";

export const STARTER_COLORS: readonly LingqituColor[] = STARTER_DOT_COLORS;

/** A new bot's first look: always the mascot's own shape, in a colour no bot here wears yet. */
export function freshLook(
  bots: ReadonlyArray<{ color: LingqituColor; bodyColor?: string | null }>,
  random: () => number = Math.random,
): { color: LingqituColor; bodyColor?: string; mascotBody: MascotBodyId } {
  return { ...uniqueDotLook(bots, random), mascotBody: DEFAULT_MASCOT_BODY };
}
