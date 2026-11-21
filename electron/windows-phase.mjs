/** Phase 1 desktop is Windows. Nothing picked there reads as Simplified Chinese.
 * "" is still an explicit choice to follow the system. */
export const PHASE1_DESKTOP_PLATFORM = "win32";
export const PHASE1_DEFAULT_LANGUAGE = "zh";
export const PHASE1_UNSIGNED_INSTALLER = "阶段一的 Windows 安装包可能没有数字签名。Windows 可能提示未知发布者。";

export function phase1WindowsDesktop(platform) {
  return platform === PHASE1_DESKTOP_PLATFORM;
}

export function phase1DesktopLanguage(platform, saved) {
  if (phase1WindowsDesktop(platform) && (saved === null || saved === undefined)) return PHASE1_DEFAULT_LANGUAGE;
  return null;
}
