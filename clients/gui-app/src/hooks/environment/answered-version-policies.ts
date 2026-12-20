import type { QueryClient } from "@tanstack/react-query";
import type { HostVersionPolicyResult } from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import type { EnvironmentHostListResponseV13 } from "@traycer/protocol/host/environment/contracts";
import { hostQueryKeys } from "@/lib/query-keys";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

const HOST_LIST_METHOD = "environment.host.list";

/** What a version-policy write's answer says the host now holds. */
export type AnsweredVersionPolicy = Pick<
  HostVersionPolicyResult,
  "updatePolicy" | "desiredVersion"
>;

interface AnsweredPolicyMark extends AnsweredVersionPolicy {
  readonly readOrder: number;
}

const answeredPolicies = new Map<string, AnsweredPolicyMark>();
let hostListReadOrder = 0;

/** An answer belongs to the account that pressed: a sign-out or a switch drops them all. */
function clearAnsweredPolicies(): void {
  answeredPolicies.clear();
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
export function withAnsweredVersionPolicies(
  response: EnvironmentHostListResponseV13,
  readOrder: number,
): EnvironmentHostListResponseV13 {
  if (answeredPolicies.size === 0) return response;
  return withHosts(
    response,
    response.hosts.map((host) => {
      const answered = answeredPolicies.get(host.hostId);
      if (answered === undefined) return host;
      if (readOrder > answered.readOrder) {
        answeredPolicies.delete(host.hostId);
        return host;
      }
      return withPolicy(host, answered);
    }),
  );
}

/**
 * A version-policy write's answer, written onto every cached host list in
 * the turn it lands, so the row, its Auto-update switch and the Update count
 * change with the answer. A host-list read sent before it cannot bring the
 * old policy back.
 */
export function recordAnsweredVersionPolicy(
  client: QueryClient,
  hostId: string,
  policy: AnsweredVersionPolicy,
  isCurrentAccount: () => boolean,
): void {
  if (!isCurrentAccount()) return;
  clearOnAccountChange(clearAnsweredPolicies);
  answeredPolicies.set(hostId, {
    updatePolicy: policy.updatePolicy,
    desiredVersion: policy.desiredVersion,
    readOrder: hostListReadOrder,
  });
  for (const query of client.getQueryCache().findAll()) {
    if (!hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, HOST_LIST_METHOD))
      continue;
    const data: unknown = query.state.data;
    if (!isHostListResponse(data)) continue;
    const next = withHosts(
      data,
      data.hosts.map((host) =>
        host.hostId === hostId ? withPolicy(host, policy) : host,
      ),
    );
    if (next !== data) client.setQueryData(query.queryKey, next);
  }
}

function withPolicy<
  Host extends EnvironmentHostListResponseV13["hosts"][number],
>(host: Host, policy: AnsweredVersionPolicy): Host {
  if (
    host.updatePolicy === policy.updatePolicy &&
    host.desiredVersion === policy.desiredVersion
  ) {
    return host;
  }
  return {
    ...host,
    updatePolicy: policy.updatePolicy,
    desiredVersion: policy.desiredVersion,
  };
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
