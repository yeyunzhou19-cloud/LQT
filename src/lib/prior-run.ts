// Read before main.tsx's first-paint writes: applySkin stamps lingqitu-skin on every boot.
const PRIOR_RUN_KEYS = ["lingqitu-skin", "lingqitu-installed", "lingqitu-email-gate", "lingqitu-drafts", "lingqitu-show-threads"];

export function hasPriorRun(store: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return PRIOR_RUN_KEYS.some((key) => store?.getItem(key) != null);
  } catch {
    return false;
  }
}
