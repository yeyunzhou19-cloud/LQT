const ALLOWED_PACKAGE_HOSTS = new Set(["github.com", "www.github.com", "raw.githubusercontent.com"]);

export function packageUrlFromDeepLink(rawValue) {
  let link;
  try {
    link = new URL(String(rawValue));
  } catch {
    return null;
  }
  if (link.protocol !== "lingqitu:" || link.hostname !== "install") return null;
  const rawPackage = link.searchParams.get("url");
  if (!rawPackage) return null;
  let packageUrl;
  try {
    packageUrl = new URL(rawPackage);
  } catch {
    return null;
  }
  if (
    packageUrl.protocol !== "https:" ||
    packageUrl.username ||
    packageUrl.password ||
    packageUrl.port ||
    !ALLOWED_PACKAGE_HOSTS.has(packageUrl.hostname) ||
    !packageUrl.pathname.match(/\.(?:md|json)$/)
  ) return null;
  return packageUrl.toString();
}

const ORDER_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** In-app return after the https pay return. Alipay itself is not given this scheme.
 * The live return redirects to lingqitu://pay/success?orderId=<id>. */
export function paySuccessFromDeepLink(rawValue) {
  let link;
  try {
    link = new URL(String(rawValue));
  } catch {
    return null;
  }
  if (link.protocol !== "lingqitu:" || link.hostname !== "pay" || link.pathname !== "/success" || link.hash || link.username || link.password) return null;
  const keys = [...link.searchParams.keys()];
  if (keys.length === 0) return { orderId: "" };
  if (keys.length !== 1 || keys[0] !== "orderId") return null;
  const orderId = link.searchParams.get("orderId") ?? "";
  if (!ORDER_ID.test(orderId)) return null;
  return { orderId };
}

export function packageUrlFromCommandLine(argv) {
  for (const value of argv) {
    const parsed = packageUrlFromDeepLink(value);
    if (parsed) return parsed;
  }
  return null;
}

export function paySuccessFromCommandLine(argv) {
  for (const value of argv) {
    const parsed = paySuccessFromDeepLink(value);
    if (parsed) return parsed.orderId;
  }
  return null;
}
