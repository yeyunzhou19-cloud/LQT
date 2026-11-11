export const APP_NAME = "灵启途";
export const APP_REPOSITORY = "https://github.com/yeyunzhou19-cloud/LQT";
export const HELP_CENTER_URL = "https://vgyryo.com/help/";
export const DOCS_URL = HELP_CENTER_URL;
export const APPROVAL_LEVELS_URL = `${HELP_CENTER_URL}#approvals`;
export const PASSKEY_HELP_URL = `${HELP_CENTER_URL}#passkeys`;
export const FEEDBACK_URL = "https://vgyryo.com/feedback/";
export const RELEASES_URL = `${APP_REPOSITORY}/releases`;
export const PRICING_URL = "https://vgyryo.com";
export const CLOUD_PLAN_URL = "https://vgyryo.com/app/";
export function withSource(url: string, source: string): string {
  const target = new URL(url);
  target.searchParams.set("src", source);
  return target.href;
}
export const LICENSE_URL = `${APP_REPOSITORY}/blob/main/LICENSE`;
export const IOS_APP_STORE_URL = "https://vgyryo.com/#client";
export const ANDROID_APK_URL = "https://vgyryo.com/#client";

export function appVersion(): string {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
}

const PLATFORM_NAMES: Record<string, string> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

export function platformLabel(platform?: string): string | null {
  return (platform && PLATFORM_NAMES[platform]) ?? null;
}

export async function openExternalLink(url: string): Promise<void> {
  if (window.ogb?.openExternal) {
    await window.ogb.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

/** A browser hands a mailto: link to its own mail app; the desktop app's window may not navigate to one, so main opens it. */
export async function openEmailDraft(url: string): Promise<void> {
  if (window.ogb) return openExternalLink(url);
  window.location.href = url;
}
