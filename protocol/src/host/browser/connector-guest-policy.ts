import type { BrowserCdpResult } from "./contracts";

export const CONNECTOR_GUEST_REFUSAL = "Return to the app and try again.";
const CONNECTOR_GUEST_HEADER = "X-Traycer-Browser-Guest";

const authnOrigins = [
  "https://authn.traycer.ai",
  "https://authn.dev.traycer.ai",
];
const dashboardOrigins = [
  "https://traycer.ai",
  "https://dev.traycer.ai",
  "https://app.traycer.ai",
  "https://app.dev.traycer.ai",
];

type GuestDeployment =
  | { readonly authnBaseUrl: string; readonly cloudUiBaseUrl?: string }
  | { readonly authnApiUrl: string }
  | null;

// The browser-wide CDP filter is only a prefilter. Check the parsed origin
// again before changing any request, including after each redirect.
export function connectorGuestPatterns(authnApiUrl: string): string[] {
  const patterns = new Set<string>();
  for (const base of [...authnOrigins, ...dashboardOrigins, authnApiUrl]) {
    const url = new URL(base);
    const host = url.hostname.replace(/\.$/, "");
    const port = url.port === "" ? "" : `:${url.port}`;
    for (const name of host.startsWith("[") ? [host] : [host, host + "."]) {
      patterns.add(`${url.protocol}//${name}${port}/*`);
      patterns.add(`${url.protocol}//*@${name}${port}/*`);
    }
  }
  return [...patterns];
}

function routePath(pathname: string): string {
  // Match escaped route characters too, even when a proxy normalizes the
  // separator before Authn receives the request.
  const decoded = pathname
    .replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/[\\/]+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase();
  if (!decoded.includes("/.")) return decoded;
  const parts: string[] = [];
  for (const segment of decoded.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== "" && segment !== ".") parts.push(segment);
  }
  return parts.length === 0 ? "" : "/" + parts.join("/");
}

/** Shared callbacks have only one authority for v1 ownership, the server.
 * Mark them even when the guest changes its UA or supplies its own headers.
 * Dashboard pages can run their normal callback capture in the guest. */
export function connectorGuestAction(
  raw: string,
  deployment: GuestDeployment,
): "deny" | "mark" | "dashboard" | "allow" {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "allow";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return /^traycer(?:-[a-z0-9-]+)?:$/.test(url.protocol) &&
      url.hostname.toLowerCase() === "connector" &&
      ["/return", "/retry"].includes(routePath(url.pathname))
      ? "deny"
      : "allow";
  }
  const origin = url.origin.replace(/\.(?=:\d+$|$)/, "");
  const authn =
    deployment !== null && "authnApiUrl" in deployment
      ? deployment.authnApiUrl
      : deployment?.authnBaseUrl;
  const dashboard =
    deployment !== null && "cloudUiBaseUrl" in deployment
      ? deployment.cloudUiBaseUrl
      : null;
  // The minimum supported Android WebView lacks the static URL parser.
  let configured: URL | null;
  try {
    configured = authn ? new URL(authn) : null;
  } catch {
    configured = null;
  }
  if (origin === configured?.origin || authnOrigins.includes(origin)) {
    const canonical = routePath(url.pathname);
    const basePath =
      configured !== null && origin === configured.origin
        ? routePath(configured.pathname)
        : "";
    const path =
      basePath !== "" && canonical.startsWith(basePath + "/api/")
        ? canonical.slice(basePath.length)
        : canonical;
    if (
      path === "/api/connector-returns/callback/jira" ||
      path === "/api/connector-returns/callback/sentry" ||
      path === "/api/github-app/callback" ||
      path === "/api/connector-installs/teams/admin-consent"
    )
      return "mark";
    if (
      /^\/api\/connector-returns\/(?:launch|receive|return|callback|linear-approval)(?:\/|$)/.test(
        path,
      )
    ) {
      return "deny";
    }
  }
  if (origin === dashboard || dashboardOrigins.includes(origin)) {
    const path = routePath(url.pathname);
    if (
      path === "/connect/launch" ||
      path === "/connect/return" ||
      path === "/linear/approve"
    )
      return "deny";
    if (path === "/github") {
      // Keep even misplaced handles out of history and transport. The
      // dashboard alone decides which returns it accepts.
      const fragment = new URLSearchParams(url.hash.slice(1));
      if (
        ["github_legacy", "github_return"].some(
          (key) => fragment.has(key) || url.searchParams.has(key),
        ) ||
        [
          "state",
          "code",
          "error",
          "error_description",
          "error_uri",
          "installation_id",
          "setup_action",
        ].some((key) => url.searchParams.has(key))
      )
        return "dashboard";
    }
    if (
      path.startsWith("/connector/oauth/callback/") ||
      path === "/mcp/oauth/callback"
    )
      return "dashboard";
  }
  return "allow";
}

export function guestCallbackHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const result = { ...headers };
  for (const key of Object.keys(result)) {
    if (key.toLowerCase() === CONNECTOR_GUEST_HEADER.toLowerCase())
      delete result[key];
  }
  result[CONNECTOR_GUEST_HEADER] = "1";
  return result;
}

/** Explicit navigation or agent input leaves the browser process. A shared
 * GET with private parameters must stay in the browser for Authn to classify. */
export function refuseGuestTransport(
  raw: string,
  deployment: GuestDeployment,
): boolean {
  const action = connectorGuestAction(raw, deployment);
  if (action === "deny") return true;
  if (action === "allow") return false;
  const url = new URL(raw);
  return url.hash !== "" || url.search !== "";
}

/** Preserve route identity for history and origin policy, never callback data. */
export function guestVisibleUrl(
  raw: string,
  deployment: GuestDeployment,
): string {
  if (connectorGuestAction(raw, deployment) === "allow") return raw;
  const url = new URL(raw);
  return url.origin === "null" ? "about:blank" : url.origin + url.pathname;
}

/** The launch binding belongs exclusively to the external browser jar. */
export function isGuestCookie(cookie: { readonly name: string }): boolean {
  return !cookie.name.startsWith("__Host-connector-return-");
}

/** History can retain the original URL even after the callback scrubs it.
 * Chromium may also use the URL as the title of an untitled document. */
export function guestCdpResult(
  result: BrowserCdpResult,
  deployment: GuestDeployment,
): BrowserCdpResult {
  if (!result.ok) return result;
  if (result.kind === "cdpGetNavigationHistory") {
    return {
      ...result,
      entries: result.entries.map((entry) => {
        const url = guestVisibleUrl(entry.url, deployment);
        return { ...entry, url, title: url === entry.url ? entry.title : "" };
      }),
    };
  }
  if (result.kind === "cdpGetFrameTree") {
    return {
      ...result,
      frames: result.frames.map((frame) => ({
        ...frame,
        url: guestVisibleUrl(frame.url, deployment),
      })),
    };
  }
  return result;
}
