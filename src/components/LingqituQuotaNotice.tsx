import { Info } from "lucide-react";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";

export function LingqituQuotaNotice() {
  const { dispatch } = useStore();
  return (
    <div role="note" data-lingqitu-quota-notice className="flex justify-start">
      <div className="w-fit max-w-[min(var(--chat-bubble-max),var(--chat-bubble-pct))] rounded-xl border border-hairline/60 bg-raised/50 px-3.5 py-2.5 text-[14px] text-ink">
        <div className="flex items-start gap-2">
          <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-secondary" />
          <span className="min-w-0 break-words">{t("lingqitu.quota.spent")}</span>
        </div>
        <button
          type="button"
          onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "engines" })}
          className="ui-button ui-button-md ui-button-primary mt-2 rounded-full"
        >
          {t("lingqitu.quota.buy")}
        </button>
      </div>
    </div>
  );
}
