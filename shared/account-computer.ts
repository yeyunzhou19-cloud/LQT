const SHENZHEN = new Set(["vgyryo.com", "www.vgyryo.com"]);

/** The picture address the sidebar may load. It is the US instance, not Shenzhen and not a model route. */
export function accountComputerFrame(value: string): string | null {
  if (typeof value !== "string" || value.length > 4096) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const local = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if ((url.protocol !== "https:" && !local) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (SHENZHEN.has(host) || host === "fly.dev" || host.endsWith(".fly.dev")) return null;
  if (url.pathname.startsWith("/v1/") || url.pathname.startsWith("/api/")) return null;
  if (url.hash.length < 2) return null;
  return url.href;
}
