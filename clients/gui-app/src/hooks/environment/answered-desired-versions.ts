import type { QueryClient } from "@tanstack/react-query";
import type { EnvironmentHostListResponseV13 } from "@traycer/protocol/host/environment/contracts";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const HOST_LIST_METHOD = "environment.host.list";

interface AnsweredDesiredVersion {
  readonly version: string;
  readonly readOrder: number;
}

const answeredDesiredVersions = new Map<string, AnsweredDesiredVersion>();
let hostListReadOrder = 0;
let clearsOnAccountChange = false;

/** An answer belongs to the account that pressed: a sign-out or a switch drops them all. */
function clearOnAccountChange(): void {
  if (clearsOnAccountChange) return;
  clearsOnAccountChange = true;
  useAuthStore.subscribe((next, previous) => {
    if (
      next.contextMetadata?.userId !== previous.contextMetadata?.userId ||
      next.status === "signed-out" ||
      next.status === "signing-in"
    ) {
      answeredDesiredVersions.clear();
    }
  });
}

/** Drops every answer so one test cannot pin the next. */
export function clearAnsweredDesiredVersions(): void {
  answeredDesiredVersions.clear();
}

/**
 * The send order of an `environment.host.list` read. Called when the read is
 * sent, before it is awaited, so an answer that lands while it is out still
 * outranks it.
 */
export function noteHostListReadStarted(): number {
  hostListReadOrder += 1;
  return hostListReadOrder;
}

/**
 * A host-list answer with each version-policy answer given after this read
 * was sent written on top of it. A read sent after an answer speaks for that
 * host and retires the answer.
 */
export function withAnsweredDesiredVersions(
  response: EnvironmentHostListResponseV13,
  readOrder: number,
): EnvironmentHostListResponseV13 {
  if (answeredDesiredVersions.size === 0) return response;
  return withHosts(
    response,
    response.hosts.map((host) => {
      const answered = answeredDesiredVersions.get(host.hostId);
      if (answered === undefined) return host;
      if (readOrder > answered.readOrder) {
        answeredDesiredVersions.delete(host.hostId);
        return host;
      }
      if (host.desiredVersion === answered.version) return host;
      return { ...host, desiredVersion: answered.version };
    }),
  );
}

/**
 * A version-policy write's answer, written onto every cached host list in
 * the turn it lands, so the row and the Update count change with the answer.
 * A host-list read sent before it cannot bring the old desired version back.
 */
export function recordAnsweredDesiredVersion(
  client: QueryClient,
  hostId: string,
  version: string,
  isCurrentAccount: () => boolean,
): void {
  if (!isCurrentAccount()) return;
  clearOnAccountChange();
  answeredDesiredVersions.set(hostId, {
    version,
    readOrder: hostListReadOrder,
  });
  for (const query of client.getQueryCache().findAll()) {
    if (!hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, HOST_LIST_METHOD))
      continue;
    const data: unknown = query.state.data;
    if (!isHostListResponse(data)) continue;
    const next = withDesiredVersion(data, hostId, version);
    if (next !== data) client.setQueryData(query.queryKey, next);
  }
}

function withDesiredVersion(
  response: EnvironmentHostListResponseV13,
  hostId: string,
  version: string,
): EnvironmentHostListResponseV13 {
  return withHosts(
    response,
    response.hosts.map((host) =>
      host.hostId !== hostId || host.desiredVersion === version
        ? host
        : { ...host, desiredVersion: version },
    ),
  );
}

/** The response with these hosts; the same response when none changed, so the cache keeps it. */
function withHosts(
  response: EnvironmentHostListResponseV13,
  hosts: EnvironmentHostListResponseV13["hosts"],
): EnvironmentHostListResponseV13 {
  return hosts.some((host, index) => host !== response.hosts[index])
    ? { ...response, hosts }
    : response;
}

function isHostListResponse(
  data: unknown,
): data is EnvironmentHostListResponseV13 {
  if (typeof data !== "object" || data === null || !("hosts" in data)) {
    return false;
  }
  const hosts: unknown = data.hosts;
  if (!Array.isArray(hosts)) return false;
  return hosts.every(
    (host: unknown) =>
      typeof host === "object" &&
      host !== null &&
      "hostId" in host &&
      typeof host.hostId === "string",
  );
}
