import { shallow } from "zustand/shallow";
import { offlineHostHealth } from "@/components/settings/host-scope/host-health";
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
  return hostsLastSeenAt(lastBuild.hosts, nowMs);
}

function sameSources(a: HostScopeSources, b: HostScopeSources): boolean {
  const { localService: aService, ...aRest } = a;
  const { localService: bService, ...bRest } = b;
  // Each reader derives this machine's service for itself, so it is compared
  // by its fields. Every other source is one object for all readers.
  return shallow(aRest, bRest) && shallow(aService, bService);
}

/** The rows worded for `nowMs`; the same array when no wording differs. */
function hostsLastSeenAt(
  hosts: readonly HostScopeOption[],
  nowMs: number,
): readonly HostScopeOption[] {
  const worded = hosts.map((host) => {
    if (host.health.state !== "offline") return host;
    const health = offlineHostHealth(host.item, nowMs);
    return health.detail === host.health.detail ? host : { ...host, health };
  });
  return shallow(worded, hosts) ? hosts : worded;
}
