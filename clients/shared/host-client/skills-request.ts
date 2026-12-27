// Runs in desktop main or the phone's shell: traycer-server's CORS list does not
// take the app renderer. Sent once, following no redirect; nothing here throws,
// logs or answers with any part of the request. It knows the skills routes by
// name and nothing of their shapes: the app parses each answer itself.
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/** The margin over the server's own 60 s request limit lets its answer arrive first. */
const SKILLS_REQUEST_TIMEOUT_MS = 70_000;

/** The skills screen's routes under `api/skills/`; nothing else is sent. */
export const SKILLS_ROUTES = [
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "write",
  "new-skills",
  "switch",
  "traycer-skill",
  "later-traycer-skills",
  "traycer-files",
  "places",
  "activity",
  "log",
  "seen",
  "settings",
  "worker-changes",
  "repository/scan",
  "repository/import",
  "repository/check",
  "repository/list",
  "repository/follow",
  "repository/stop",
] as const;

export type SkillsRoute = (typeof SKILLS_ROUTES)[number];

export function isSkillsRoute(value: unknown): value is SkillsRoute {
  return SKILLS_ROUTES.some((route) => route === value);
}

/**
 * `answered` carries any status the server gave, a refusal included, with its
 * text (null for a failure body too large to keep). `unauthorized` is the shell
 * holding no sign-in; a 401 arrives as `answered`.
 */
export type SkillsRequestResult =
  | {
      readonly kind: "answered";
      readonly status: number;
      readonly text: string | null;
    }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "no_response" };

/**
 * `proxyToken`: the IAP id-token a staging shell mints, sent as
 * `Proxy-Authorization`. A caller with no IAP proxy passes `null`.
 */
export async function skillsRequestViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  route: SkillsRoute,
  body: object,
): Promise<SkillsRequestResult> {
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;
  const headers: Record<string, string> =
    proxyToken === null
      ? {}
      : { "Proxy-Authorization": `Bearer ${proxyToken}` };
  headers.Authorization = `Bearer ${bearerToken}`;
  headers.Accept = "application/json";
  headers["Content-Type"] = "application/json";
  const abort = composeRequestAbort(null, SKILLS_REQUEST_TIMEOUT_MS);
  try {
    const answer = await untilAborted(
      transport({
        url: new URL(`api/skills/${route}`, base).toString(),
        method: "POST",
        headers,
        body,
        signal: abort.signal,
      }),
      abort.signal,
    );
    return { kind: "answered", status: answer.status, text: answer.text };
  } catch {
    return { kind: "no_response" };
  } finally {
    abort.clear();
  }
}
