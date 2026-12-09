import { useSyncExternalStore } from "react";
import { t } from "@/lib/i18n";
import {
  answerLocalComputerNod,
  localComputerNodOpen,
  subscribeLocalComputerNod,
} from "@/lib/local-computer-nod";

export function LocalScreenshotCopy({ className = "mt-3 text-[13px] leading-relaxed text-ink-secondary" }: { className?: string }) {
  return <p data-local-screenshot-notice className={className}>{t("computer.local.screenshots")}</p>;
}

export function LocalComputerNod() {
  const open = useSyncExternalStore(subscribeLocalComputerNod, localComputerNodOpen, localComputerNodOpen);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="local-computer-nod-title" className="w-full max-w-md rounded-xl bg-card p-4 shadow-lg">
        <h2 id="local-computer-nod-title" className="text-[15px] font-medium text-ink">{t("computer.local.title")}</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-ink">{t("computer.local.screenshots")}</p>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">{t("computer.local.nod")}</p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="flex-1 rounded-lg bg-accent py-2 text-[13px] font-medium text-white"
            onClick={() => answerLocalComputerNod(true)}
          >
            {t("computer.local.allow")}
          </button>
          <button
            type="button"
            className="flex-1 rounded-lg bg-raised py-2 text-[13px] text-ink"
            onClick={() => answerLocalComputerNod(false)}
          >
            {t("computer.local.notNow")}
          </button>
        </div>
      </div>
    </div>
  );
}
