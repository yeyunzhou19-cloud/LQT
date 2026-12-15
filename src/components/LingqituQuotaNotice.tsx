import { Info } from "lucide-react";
import { useEffect, useState } from "react";
import { fetchLingqituBoard, fetchLingqituOrder, paymentsOpenFrom } from "../../shared/lingqitu-service";
import { t } from "@/lib/i18n";
import { lingqituPayOrigin, readLingqituOrder, readLingqituSession } from "@/lib/lingqitu-chat";
import { useStore } from "@/state/store";

export const LINGQITU_QUOTA_CHANGED = "lingqitu-quota-changed";
export const LINGQITU_PAID = "lingqitu-paid";

function useOpenAccount() {
  const { dispatch } = useStore();
  return () => dispatch({ type: "toggleAppSettings", open: true, section: "general" });
}

function usePaymentsOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void fetch(`${lingqituPayOrigin()}/api/packages`, { headers: { accept: "application/json" } })
      .then((response) => response.json())
      .then((body: unknown) => { if (live) setOpen(paymentsOpenFrom(body)); })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);
  return open;
}

/** Turns left on the signed-in account, or null while unknown or signed out. A new or removed session drops the old number first. */
export function useLingqituTurns(): number | null {
  const [turns, setTurns] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    let seenToken = readLingqituSession();
    let request = 0;
    const load = () => {
      const token = readLingqituSession();
      const current = ++request;
      if (token !== seenToken) {
        seenToken = token;
        if (live) setTurns(null);
      }
      if (!token) return;
      const isCurrent = () => live && current === request && token === readLingqituSession();
      void fetchLingqituBoard(lingqituPayOrigin(), token)
        .then((board) => {
          if (isCurrent()) setTurns(typeof board?.quota.turns === "number" ? board.quota.turns : null);
        })
        .catch(() => { if (isCurrent()) setTurns(null); });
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
  const openAccount = useOpenAccount();
  const paymentsOpen = usePaymentsOpen();
  useEffect(() => { window.dispatchEvent(new Event(LINGQITU_QUOTA_CHANGED)); }, []);
  return (
    <div role="note" data-lingqitu-quota-notice className="flex justify-start">
      <div className="w-fit max-w-[min(var(--chat-bubble-max),var(--chat-bubble-pct))] rounded-xl border border-hairline/60 border-l-[3px] bg-raised/50 px-3.5 py-2.5 text-[14px] text-ink" style={{ borderLeftColor: "var(--color-blush, #fec1c9)" }}>
        <div className="flex items-start gap-2">
          <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-secondary" />
          <span className="min-w-0 break-words">{t(paymentsOpen ? "lingqitu.quota.spent" : "lingqitu.quota.spentClosed")}</span>
        </div>
        <button type="button" onClick={openAccount} className="ui-button ui-button-md ui-button-primary mt-2 rounded-full">
          {t(paymentsOpen ? "lingqitu.quota.buy" : "lingqitu.pay.closed")}
        </button>
      </div>
    </div>
  );
}

export function LingqituQuotaCard() {
  const openAccount = useOpenAccount();
  const paymentsOpen = usePaymentsOpen();
  const turns = useLingqituTurns();
  if (turns !== 0) return null;
  return (
    <section data-lingqitu-quota-card aria-labelledby="lingqitu-quota-card-title" className="mb-2 rounded-xl border border-accent-border/60 border-l-[3px] bg-accent/10 p-3 text-ink" style={{ borderLeftColor: "var(--color-blush, #fec1c9)" }}>
      <h2 id="lingqitu-quota-card-title" className="text-[13px] font-semibold leading-5">{t("lingqitu.quota.cardTitle")}</h2>
      <p className="mt-0.5 text-[12px] text-ink-secondary">{t(paymentsOpen ? "lingqitu.quota.cardBody" : "lingqitu.quota.cardBodyClosed")}</p>
      <button type="button" onClick={openAccount} className="ui-button ui-button-primary mt-2.5 w-full justify-center">
        {t(paymentsOpen ? "lingqitu.quota.buy" : "lingqitu.pay.closed")}
      </button>
    </section>
  );
}

/** A real paid order refreshes the balance and says so. Anything short of status "paid" stays quiet. */
export function LingqituPaidNote() {
  const [paid, setPaid] = useState(false);
  useEffect(() => {
    const mark = () => setPaid(true);
    window.addEventListener(LINGQITU_PAID, mark);
    return () => window.removeEventListener(LINGQITU_PAID, mark);
  }, []);
  useEffect(() => window.ogb?.onPaySuccess?.((orderId) => {
    const session = readLingqituSession();
    const id = orderId || readLingqituOrder();
    if (!session || !id) return;
    void fetchLingqituOrder(lingqituPayOrigin(), id, session).then((view) => {
      if (!view.ok || view.order.status !== "paid") return;
      window.dispatchEvent(new Event(LINGQITU_QUOTA_CHANGED));
      window.dispatchEvent(new Event(LINGQITU_PAID));
    }).catch(() => undefined);
  }), []);
  if (!paid) return null;
  return <p role="status" data-lingqitu-paid className="mb-2 rounded-xl bg-success/10 px-3 py-2 text-[12px] text-success">{t("lingqitu.pay.paid")}</p>;
}
