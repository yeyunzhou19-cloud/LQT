import { Info } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchLingqituBoard } from "../../shared/lingqitu-service";
import { t } from "@/lib/i18n";
import { useAdvancedMode } from "@/lib/interface-mode";
import { lingqituPayOrigin, readLingqituSession } from "@/lib/lingqitu-chat";
import { useStore } from "@/state/store";

export const LINGQITU_QUOTA_CHANGED = "lingqitu-quota-changed";

function useOpenPackages() {
  const { dispatch } = useStore();
  const advanced = useAdvancedMode();
  return () => dispatch({ type: "toggleAppSettings", open: true, section: advanced ? "engines" : "usage" });
}

/** Turns left on the signed-in account, or null while unknown or signed out. */
export function useLingqituTurns(): number | null {
  const [turns, setTurns] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => {
      const token = readLingqituSession();
      if (!token) return;
      void fetchLingqituBoard(lingqituPayOrigin(), token)
        .then((board) => { if (live) setTurns(typeof board?.quota.turns === "number" ? board.quota.turns : null); })
        .catch(() => undefined);
    };
    load();
    window.addEventListener("focus", load);
    window.addEventListener(LINGQITU_QUOTA_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
      window.removeEventListener(LINGQITU_QUOTA_CHANGED, load);
    };
  }, []);
  return turns;
}

export function LingqituQuotaNotice() {
  const openPackages = useOpenPackages();
  useEffect(() => { window.dispatchEvent(new Event(LINGQITU_QUOTA_CHANGED)); }, []);
  return (
    <div role="note" data-lingqitu-quota-notice className="flex justify-start">
      <div className="w-fit max-w-[min(var(--chat-bubble-max),var(--chat-bubble-pct))] rounded-xl border border-hairline/60 bg-raised/50 px-3.5 py-2.5 text-[14px] text-ink">
        <div className="flex items-start gap-2">
          <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-secondary" />
          <span className="min-w-0 break-words">{t("lingqitu.quota.spent")}</span>
        </div>
        <button type="button" onClick={openPackages} className="ui-button ui-button-md ui-button-primary mt-2 rounded-full">
          {t("lingqitu.quota.buy")}
        </button>
      </div>
    </div>
  );
}

export function LingqituQuotaCard() {
  const openPackages = useOpenPackages();
  const turns = useLingqituTurns();
  if (turns !== 0) return null;
  return (
    <section data-lingqitu-quota-card aria-labelledby="lingqitu-quota-card-title" className="mb-2 rounded-xl border border-accent-border/60 bg-accent/10 p-3 text-ink">
      <h2 id="lingqitu-quota-card-title" className="text-[13px] font-semibold leading-5">{t("lingqitu.quota.cardTitle")}</h2>
      <p className="mt-0.5 text-[12px] text-ink-secondary">{t("lingqitu.quota.cardBody")}</p>
      <button type="button" onClick={openPackages} className="ui-button ui-button-primary mt-2.5 w-full justify-center">
        {t("lingqitu.quota.buy")}
      </button>
    </section>
  );
}
