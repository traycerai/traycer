import { URL_BEARING_KEYS } from "./sentry-scrub";

/**
 * The path segments a trail URL may keep: the fixed words of the cloud routes
 * the clients call. Every other segment is replaced, because a path carries
 * identifiers between those words - a person, a team, an environment, a
 * provider organisation, a session family - and an identifier cannot be told
 * from a word by its look (an organisation handle is an ordinary word).
 *
 * HAND-KEPT, and fail-closed by construction: a route added without its words
 * here still reports its shape, with `*` where the unlisted words were. It
 * never reports more than this list allows. Add a word only when it is a
 * fixed part of a route, never a value a route carries.
 */
const ROUTE_WORDS: ReadonlySet<string> = new Set([
  "accept",
  "api",
  "apply",
  "apps",
  "attach-grant",
  "auth",
  "authorize",
  "auto-policy",
  "automation",
  "availability",
  "blob",
  "bots",
  "builds",
  "challenge",
  "changes",
  "chat-auto-archive",
  "chats",
  "claim",
  "claimed-computers",
  "connect",
  "cost",
  "credit-campaigns",
  "decide",
  "delete",
  "deregister",
  "destroy",
  "device",
  "discard",
  "end",
  "entry-states",
  "environment",
  "environment-attachment",
  "environments",
  "exchange-code",
  "grants",
  "harness-connections",
  "held",
  "hosts",
  "intents",
  "invitations",
  "items",
  "keep",
  "link",
  "log",
  "mcp-servers",
  "me",
  "members",
  "mint",
  "models",
  "move-acceptances",
  "name",
  "negotiated",
  "notification-feed",
  "organization",
  "part",
  "people",
  "profile-records",
  "provider-keys",
  "push-tokens",
  "read",
  "rebuild",
  "refresh",
  "register",
  "release-grant",
  "remote-access",
  "remove",
  "requests",
  "resolve",
  "respond",
  "resume",
  "review",
  "revision",
  "revoke-sessions",
  "rotation",
  "sandbox-setup",
  "sandboxes",
  "secrets",
  "session-grant",
  "sessions",
  "setup",
  "sign-out",
  "slack",
  "status",
  "step-up",
  "tasks",
  "team-host",
  "team-install-tokens",
  "team-release",
  "teams",
  "token",
  "traycer",
  "undo",
  "update-policy",
  "update-reply-mode",
  "update-run-settings",
  "use",
  "user",
  "v3",
  "verify",
  "versions",
  "voice",
]);

const UNLISTED_SEGMENT = "*";

/**
 * `url` reduced to its origin and its route's shape: every path segment that
 * is not a listed route word becomes `*`, and the query and fragment go. A
 * relative URL keeps no origin; a string that is not a URL is read as a path,
 * so it too keeps only listed words. For example, the path of a person in an
 * environment, `/api/v3/environments/env-7/people/user-42`, keeps `api`, `v3`,
 * `environments` and `people` and loses both ids.
 */
export function reduceUrlToRoute(url: string): string {
  const parsed = parseAbsoluteUrl(url);
  const path =
    parsed === null ? (url.split(/[?#]/, 1)[0] ?? "") : parsed.pathname;
  const route = path
    .split("/")
    .map((segment) =>
      segment.length === 0 || ROUTE_WORDS.has(segment)
        ? segment
        : UNLISTED_SEGMENT,
    )
    .join("/");
  return `${parsed === null ? "" : originOf(parsed)}${route}`;
}

function parseAbsoluteUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** `origin` is "null" for a custom scheme such as iOS's `capacitor:`. */
function originOf(url: URL): string {
  return url.origin === "null" ? `${url.protocol}//${url.host}` : url.origin;
}

/**
 * Reduces every URL a breadcrumb carries (the keys the shared scrub reduces to
 * origin and path) to its route's shape with {@link reduceUrlToRoute}. Run in
 * `beforeBreadcrumb`, so entries the SDK records itself are reduced the same
 * way as the ones a shell adds.
 */
export function reduceSentryBreadcrumbUrlsToRoutesInPlace(breadcrumb: {
  data?: { [key: string]: unknown } | undefined;
}): void {
  const data = breadcrumb.data;
  if (data === undefined) return;
  for (const key of URL_BEARING_KEYS) {
    const value = data[key];
    if (typeof value === "string") {
      data[key] = reduceUrlToRoute(value);
    }
  }
}
