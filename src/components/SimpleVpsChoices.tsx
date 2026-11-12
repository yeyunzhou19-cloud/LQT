import type { Bot } from "@/state/store";
import type { CloudBackend } from "../../shared/wire";

export function SimpleVpsChoices(_props: {
  bot: Bot;
  backend: CloudBackend;
  onBackend: (backend: CloudBackend) => void;
  onAutoStart: () => void;
}) {
  return null;
}
