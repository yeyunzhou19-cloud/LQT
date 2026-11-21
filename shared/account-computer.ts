const SHENZHEN = new Set(["vgyryo.com", "www.vgyryo.com"]);
const DOMESTIC_COMPUTER_PAGE = /^\/computer\/?$/;

/** The picture address the sidebar may load.
 * The default is the domestic computer page. An instance address still loads.
 * A model route, the US desktop gateway, and any other Shenzhen path do not. */
export function accountComputerFrame(value: string): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if ((url.protocol !== "https:" && !local) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  const domesticPage = SHENZHEN.has(host) && DOMESTIC_COMPUTER_PAGE.test(url.pathname);
  if ((SHENZHEN.has(host) && !domesticPage) || host === "fly.dev" || host.endsWith(".fly.dev")) return null;
  if (url.pathname.startsWith("/v1/") || url.pathname.startsWith("/api/")) return null;
  if (url.hash.length < 2) return null;
  return url.href;
}
