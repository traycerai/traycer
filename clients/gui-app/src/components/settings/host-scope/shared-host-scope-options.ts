import { offlineHostDetail } from "@/components/settings/host-scope/host-health";
import {
  buildHostScopeOptions,
  type BuildHostScopeOptionsInput,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";

/** What the host rows are built from, apart from the reader's clock. */
export interface HostScopeSources extends Omit<
  BuildHostScopeOptionsInput,
  "hasLiveSession" | "nowMs"
> {
  /** The listed hosts with a live session, one id a line. */
  readonly liveHostIds: string;
}

let lastBuild: {
  readonly sources: HostScopeSources;
  readonly hosts: readonly HostScopeOption[];
} | null = null;

/**
 * The host rows for one reader. Every composer, picker and sidebar on screen
 * reads the same sources, so one build serves them all until a source changes.
 * Only the "last seen" wording is each reader's own.
 */
export function sharedHostScopeOptions(
  sources: HostScopeSources,
  nowMs: number,
): readonly HostScopeOption[] {
  if (lastBuild === null || !sameSources(lastBuild.sources, sources)) {
    const live = new Set(sources.liveHostIds.split("\n"));
    const hosts = buildHostScopeOptions({
      ...sources,
      hasLiveSession: (hostId) => live.has(hostId),
      nowMs,
    });
    lastBuild = { sources, hosts };
  }
  // Kept worded, so the readers of one moment share the rows of the first.
  const hosts = hostsLastSeenAt(lastBuild.hosts, nowMs);
  lastBuild = { sources: lastBuild.sources, hosts };
  return hosts;
}

/** Field by field: every reader asks on every change, so it allocates nothing. */
function sameSources(a: HostScopeSources, b: HostScopeSources): boolean {
  return (
    a.directory === b.directory &&
    a.registry === b.registry &&
    a.localHostId === b.localHostId &&
    a.activeHostId === b.activeHostId &&
    sameService(a.localService, b.localService) &&
    a.localPlatform === b.localPlatform &&
    a.liveHostIds === b.liveHostIds &&
    a.leases === b.leases &&
    a.authorityAttached === b.authorityAttached &&
    a.localHostSettingUp === b.localHostSettingUp &&
    a.localHostTerminalRunNote === b.localHostTerminalRunNote &&
    a.sandboxes === b.sandboxes &&
    a.sandboxListFailed === b.sandboxListFailed &&
    a.teams === b.teams
  );
}

/** By its fields: each reader derives this machine's service for itself. */
function sameService(
  a: HostScopeSources["localService"],
  b: HostScopeSources["localService"],
): boolean {
  return (
    a?.state === b?.state &&
    a?.version === b?.version &&
    a?.listenUrl === b?.listenUrl &&
    a?.pid === b?.pid
  );
}

/** The rows worded for `nowMs`; the same array when no wording differs. */
function hostsLastSeenAt(
  hosts: readonly HostScopeOption[],
  nowMs: number,
): readonly HostScopeOption[] {
  const worded = (host: HostScopeOption): boolean =>
    host.health.state !== "offline" ||
    host.health.detail === offlineHostDetail(host.item, nowMs);
  if (hosts.every(worded)) return hosts;
  return hosts.map((host) =>
    worded(host)
      ? host
      : {
          ...host,
          health: {
            ...host.health,
            detail: offlineHostDetail(host.item, nowMs),
          },
        },
  );
}
