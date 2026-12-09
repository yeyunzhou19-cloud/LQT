import { useEffect, useState } from "react";
import { clearWelcomeDraft } from "@/lib/welcome-draft";
import { LOCAL_VIEWER, welcomeViewer, type WelcomeViewer } from "@/lib/onboarding";
import { api, useStore } from "@/state/store";

/**
 * Security: a remote page the desktop app loads gets a reduced but truthy window.ogb without remoteClient, and is no
 * more the owner than a browser.
 */
export function localDesktopPage(): boolean {
  return window.ogb?.remoteClient !== undefined;
}

export function useWelcomeViewer(): WelcomeViewer | null {
  const local = localDesktopPage();
  const [viewer, setViewer] = useState<WelcomeViewer | null>(local ? LOCAL_VIEWER : null);
  useEffect(() => {
    if (local) return;
    let active = true;
    void api("/api/auth/session", { timeoutMs: 10_000 })
      .then((session) => {
        if (active) setViewer(welcomeViewer(session));
      })
      .catch(() => {
        if (active) setViewer(LOCAL_VIEWER);
      });
    return () => {
      active = false;
    };
  }, [local]);
  return viewer;
}

/** Email sign-in is the only gate. The welcome, its replay, and Connect an AI stay off the screen. */
export function WelcomeGate({ viewer }: { viewer: WelcomeViewer | null }) {
  const { state, dispatch } = useStore();
  useEffect(() => {
    clearWelcomeDraft();
    if (state.welcomeOpen) dispatch({ type: "toggleWelcome", open: false });
    if (state.selectedId) return;
    const teammate = state.bots.find((bot) => !bot.hidden && bot.defaultBot)
      ?? state.bots.find((bot) => !bot.hidden && bot.chiefOfStaff)
      ?? state.bots.find((bot) => !bot.hidden);
    if (teammate) dispatch({ type: "select", id: teammate.id });
  }, [dispatch, state.bots, state.selectedId, state.welcomeOpen]);
  void viewer;
  return null;
}
