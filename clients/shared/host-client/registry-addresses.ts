/**
 * Where the sign-in server answers about a person's computers. A leaf: the
 * website's entry asks these before the app's own files have loaded.
 *
 * Every OSS reader of the registry opts into `include=sandboxState`: without
 * it authn returns no `kind: sandbox` rows at all, and with it every row
 * carries `sandboxState`, `sandboxFrozen` and `profile` (nullable). A released
 * client never sends it, so it keeps the row set and shape it parses.
 *
 * And into `owner`: the row's owner principal, a team named, so the host list
 * groups a team's hosts under it. An authn that does not know the token ignores
 * it (`parseHostListIncludes` reads only the tokens it knows) and the rows
 * carry no `owner`, which the list reads as the person's own.
 */
export const HOSTS_INCLUDE = "sandboxState,owner,pqKey";

export function hostsApiUrl(authnBaseUrl: string): string {
  const url = new URL("api/v3/hosts", withSlash(authnBaseUrl));
  url.searchParams.set("include", HOSTS_INCLUDE);
  return url.toString();
}

export function hostRouteUrl(
  authnBaseUrl: string,
  hostId: string,
  route: "session-grant" | "attach-grant",
): string {
  return new URL(
    `api/v3/hosts/${encodeURIComponent(hostId)}/${route}`,
    withSlash(authnBaseUrl),
  ).toString();
}

/** What an attach grant is asked with. */
export const ATTACH_GRANT_BODY = JSON.stringify({
  role: "client",
  session_grant_version: 2,
});

function withSlash(base: string): string {
  return base.endsWith("/") ? base : `${base}/`;
}
