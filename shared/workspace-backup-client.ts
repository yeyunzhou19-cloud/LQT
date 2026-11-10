// Exact app-owned browser state that belongs in an encrypted full backup.
// Never include cookies, authentication tokens, connection caches or unknown keys.
export const WORKSPACE_BACKUP_CLIENT_KEYS = [
  "lingqitu-drafts",
  "lingqitu-draft-attachments",
  "lingqitu-draft-send-ids",
  "lingqitu-draft-channel-modes",
  "lingqitu-skin",
  "lingqitu-show-threads",
  "lingqitu-show-run-card",
  "lingqitu-send-key",
  "lingqitu-color-user-bubbles",
  "lingqitu-chat-width",
  "lingqitu.sidebarDensity",
  "lingqitu.sidebarToolsLayout",
  "lingqitu.sidebarCollapsedSections.v1",
  "lingqitu.sidebarSectionOrder.v1",
  "lingqitu-analytics-opt-out",
  "lingqitu.remote-voice.v1",
] as const;

export type WorkspaceBackupClientState = Partial<Record<(typeof WORKSPACE_BACKUP_CLIENT_KEYS)[number], string>>;
