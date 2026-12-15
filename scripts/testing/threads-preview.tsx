import { createRoot } from "react-dom/client";
import App from "../../src/App";
import { setAnalyticsEnabled, setEmailGateDone } from "../../src/lib/analytics";
import { setAdvancedMode } from "../../src/lib/interface-mode";
import { lingqituPayOrigin } from "../../src/lib/lingqitu-chat";
import { GROK_MOVE_NOTICE } from "../../src/lib/notices";
import { markSimpleModePromptSeen } from "../../src/lib/simple-mode-prompt";
import { applySkinChoice, readSkinChoice } from "../../src/lib/skins";
import "../../src/styles.css";

// This entry point is served only by the disposable verification launcher.
// The fixture session ("0" * 64) only bypasses the UI sign-in gate: answer
// /api/board locally so PaymentGateSync unblocks the composer, and keep the
// fake token off the verification server so defaultSelection() stays on the
// fake Claude CLI rather than routing new bots to lingqitu-us.
const FIXTURE_SESSION = "0".repeat(64);
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (localStorage.getItem("lingqitu.session") === FIXTURE_SESSION) {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (url === `${lingqituPayOrigin()}/api/board`) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, tasks: [], quota: { turns: 100, total: 100 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    }
    if (url === "/api/lingqitu/session" && method === "PUT") {
      return Promise.resolve(new Response(JSON.stringify({ signedIn: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    }
  }
  return nativeFetch(input, init);
};

// The voice-latency harness opts in with ?ombVoiceProbe=1; the recorder in
// src/lib/voice-latency-probe stays inert without this sink.
if (new URLSearchParams(location.search).has("ombVoiceProbe")) {
  (window as typeof window & { __ombVoiceProbe?: unknown[] }).__ombVoiceProbe = [];
}
setAnalyticsEnabled(false);
// ?onboarding=1 plays a brand-new install, and a new install opens in Simple mode.
if (new URLSearchParams(location.search).has("onboarding")) setAdvancedMode(false);
else setEmailGateDone("skipped");
// Every launch is a new browser, so the once-per-browser Simple mode popup shows only with ?simpleModePrompt=1.
if (!new URLSearchParams(location.search).has("simpleModePrompt")) markSimpleModePromptSeen();
// The same for the once-per-person Move from Grok Bot popup, with ?grokMovePopup=1.
if (!new URLSearchParams(location.search).has("grokMovePopup")) localStorage.setItem(GROK_MOVE_NOTICE, "1");
applySkinChoice(readSkinChoice());
createRoot(document.getElementById("root")!).render(<App />);
