// Runs in desktop main or the phone's shell: traycer-server's CORS list does not
// take the app renderer. Sent once, following no redirect; nothing here throws,
// logs or answers with any part of the request. It knows the skills routes by
// name and nothing of their shapes: the app parses each answer itself.
import { signedInPostViaHttp, type SignedInPostResult } from "./signed-in-post";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/** The skills screen's routes under `api/skills/`; nothing else is sent. */
export const SKILLS_ROUTES = [
  "list",
  "deleted",
  "history",
  "version",
  "files",
  "write",
  "traycer-skill",
  "traycer-files",
  "places",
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

export type SkillsRequestResult = SignedInPostResult;

/**
 * `proxyToken`: the IAP id-token a staging shell mints, sent as
 * `Proxy-Authorization`. A caller with no IAP proxy passes `null`.
 */
export function skillsRequestViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  route: SkillsRoute,
  body: object,
): Promise<SkillsRequestResult> {
  return signedInPostViaHttp(
    serverBaseUrl,
    bearerToken,
    proxyToken,
    transport,
    `api/skills/${route}`,
    body,
  );
}
