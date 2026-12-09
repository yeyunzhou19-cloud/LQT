export const PHASE1_DESKTOP_PLATFORM: "win32";
export const PHASE1_DEFAULT_LANGUAGE: "zh";
export const PHASE1_UNSIGNED_INSTALLER: string;
export function phase1WindowsDesktop(platform: string | null | undefined): boolean;
export function phase1DesktopLanguage(platform: string | null | undefined, saved: string | null | undefined): "zh" | null;
