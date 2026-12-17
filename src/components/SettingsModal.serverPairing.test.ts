import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettingsSection } from "@/state/store";
import { SettingsModal } from "./SettingsModal";

// Companion / server pairing and People stay off the settings rail in 灵启途 (USER_HIDDEN_SETTINGS).
const fixture = vi.hoisted(() => ({ section: "companion" as AppSettingsSection, config: undefined as { cloudHome?: boolean } | undefined, phonePairing: 0 }));
vi.mock("@/lib/interface-mode", () => ({ useAdvancedMode: () => true, setAdvancedMode: () => {} }));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({ capabilities: {} }) }));

vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: vi.fn(),
  useStore: () => ({ state: { appSettingsSection: fixture.section, config: fixture.config, appSettingsPhonePairing: fixture.phonePairing }, dispatch: vi.fn() }),
}));
vi.mock("./RemoteComputerSection", () => ({ RemoteComputerSection: () => null }));
vi.mock("./CustomDomainSettings", () => ({ CustomDomainSettings: () => null }));
vi.mock("./PhoneDevicesSection", () => ({ PhoneDevicesSection: ({ focusRequest }: { focusRequest?: number }) => `COMPANION_SECTION focus=${focusRequest ?? 0}` }));
vi.mock("./ServerPairingCard", () => ({ ServerPairingCard: ({ cloudHome, focusRequest }: { cloudHome?: boolean; focusRequest?: number }) => `SERVER_PAIRING_CARD_MARKER${cloudHome ? " cloud" : ""} focus=${focusRequest ?? 0}` }));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.section = "companion";
  fixture.config = undefined;
  fixture.phonePairing = 0;
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const render = () => renderToStaticMarkup(createElement(SettingsModal));

describe("Settings → Remote access: kept off the settings rail", () => {
  it("hides companion, server pairing, and People in browser, desktop, remote client, and cloudHome modes", () => {
    for (const win of [{}, { ogb: {} }, { ogb: { companion: {} } }, { ogb: { remoteClient: { active: true } } }, { ogb: { cloudPlan: {} } }]) {
      fixture.config = undefined;
      vi.stubGlobal("window", win);
      const html = render();
      expect(html).not.toContain("SERVER_PAIRING_CARD_MARKER");
      expect(html).not.toContain("COMPANION_SECTION");
      expect(html).not.toContain(">People<");
      fixture.config = { cloudHome: true };
      const cloudHtml = render();
      expect(cloudHtml).not.toContain("SERVER_PAIRING_CARD_MARKER");
      expect(cloudHtml).not.toContain("COMPANION_SECTION");
      expect(cloudHtml).not.toContain(">People<");
    }
  });
});
