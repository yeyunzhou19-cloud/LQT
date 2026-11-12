import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";

export function LocalComputerBorder() {
  const [operating, setOperating] = useState(false);
  useEffect(() => {
    let stop = false;
    const tick = () => {
      void fetch("/api/local-computer/operating")
        .then((response) => (response.ok ? response.json() : null))
        .then((body: { operating?: boolean } | null) => {
          if (!stop) setOperating(body?.operating === true);
        })
        .catch(() => undefined);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);
  if (!operating) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[80] border-4 border-accent" role="status">
      <div className="pointer-events-auto absolute right-3 top-3 flex items-center gap-2 rounded-lg bg-card px-3 py-2 shadow">
        <span className="text-[13px] text-ink">{t("computer.local.operating")}</span>
        <button
          type="button"
          className="rounded-md bg-accent px-2 py-1 text-[13px] font-medium text-white"
          onClick={() => {
            setOperating(false);
            void fetch("/api/local-computer/interrupt", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            }).catch(() => undefined);
          }}
        >
          {t("computer.local.stop")}
        </button>
      </div>
    </div>
  );
}
