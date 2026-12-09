import { phase1WindowsDesktop } from "../../electron/windows-phase.mjs";
import { t } from "@/lib/i18n";

export function WindowsInstallerNotice({ className }: { className?: string }) {
  if (typeof window === "undefined" || !phase1WindowsDesktop(window.ogb?.platform)) return null;
  return <p data-windows-unsigned-installer className={className}>{t("settings.updates.unsigned")}</p>;
}
