import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  POOL_HOST_ID,
  POOL_HOST_LABEL,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { isUnknownHost } from "@/lib/host/constants";
import { isLocalHostBootingEntry } from "@/lib/host/transport-key";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import type { HostReachability } from "@/hooks/agent/use-host-reachability";

/** Directory verdict shared by individual and fleet readers. */
export function hostDirectoryVerdict(input: {
  readonly hostId: string;
  readonly directory: readonly HostDirectoryEntry[] | undefined;
  readonly directoryLoading: boolean;
  readonly hasReadySession: boolean;
  readonly poolRestartExpected: boolean;
}): HostReachability {
  const {
    hostId,
    directory,
    directoryLoading,
    hasReadySession,
    poolRestartExpected,
  } = input;
  if (hostId === POOL_HOST_ID) {
    return {
      status:
        poolRestartExpected && !hasReadySession ? "host-starting" : "reachable",
      hostLabel: POOL_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "pool",
    };
  }
  if (directory === undefined) {
    // The directory query is disabled when no host binding exists
    // (e.g., test harnesses that do not mount the renderer's host
    // provider). With no source of truth we cannot gate the tile;
    // fall through to "reachable" so the live render path proceeds.
    if (!directoryLoading) {
      return {
        status: "reachable",
        hostLabel: UNNAMED_HOST_LABEL,
        unavailability: null,
        basis: "directory",
        hostKind: "unknown",
      };
    }
    return {
      status: "checking",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    };
  }
  if (isUnknownHost(hostId)) {
    return {
      status: "reachable",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    };
  }
  // An EMPTY directory means this machine's own host has not published
  // yet (boot, ensure/respawn in progress, post-wake re-probe) AND no
  // remote fetch has resolved a registry twin for it either - remote
  // discovery is a real registry fetch now (`HostDirectoryService`'s
  // `remoteEntries`), not the stub this comment used to describe, so an
  // empty list is genuine "nothing known yet", not "local-only by
  // construction". No bound host's fate is knowable in that state, so it
  // is "host-starting", never a per-tab death: the 2026-07-14 incident
  // rendered every chat as "Bound host is offline" + Clone CTA (and
  // terminals as "permanently closed") from exactly this window.
  if (directory.length === 0) {
    return {
      status: "host-starting",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    };
  }
  const entry = directory.find((e) => e.hostId === hostId);
  if (entry === undefined) {
    // A bound host the directory does not list at all: a machine that left
    // the account, or a past identity's. `unknown` rather than `remote` -
    // there is no entry to read a kind off, and inferring one from "it is
    // not the local host" would be a guess dressed as a fact.
    return {
      status: "unreachable",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: "offline",
      basis: "directory",
      hostKind: "unknown",
    };
  }
  // The same "not published yet" state as the empty-directory arm above,
  // wearing a different shape. When this machine's local snapshot is absent,
  // `HostDirectoryService.snapshot()` substitutes the registry's twin of this
  // machine as a LOCAL entry with `websocketUrl: null` and a hardcoded
  // `unavailable` - a row that exists purely to keep the id selectable while
  // the local provisioning lifecycle stays armed. Nothing else in the
  // directory produces that pair, and its `unavailable` is about DIALABILITY,
  // not about the host being dead.
  //
  // Reading it as a per-tab death is the 2026-08-11 incident's freshly-derived
  // half: the registry twin arrives from the cloud before the local snapshot
  // arrives from the shell, so on every relaunch there was a window - and,
  // while the host stayed busy, an unbounded one - where the directory was
  // NON-empty and the 2026-07-14 protection above therefore did not apply.
  // Same unknowable state, same answer.
  //
  // This cannot resurrect the 2026-08-08 failure it looks adjacent to. That
  // one was a tile dialing a corpse forever; this entry carries no
  // `websocketUrl`, so `dialableHostEndpoint` refuses it and there is nothing
  // to dial. The genuinely-dead LOCAL host reaches the user through the
  // readiness controller's provisioning/Retry card, which this row is
  // deliberately shaped to keep armed.
  if (isLocalHostBootingEntry(entry)) {
    return {
      status: "host-starting",
      hostLabel: hostNameFromLabel(entry.label, hostId),
      unavailability: null,
      basis: "directory",
      hostKind: "local",
    };
  }
  // Remote entries answer from their directory status, same as local ones.
  // This used to hardwire "reachable" for any remote entry, on the theory
  // that presence leases are My-Hosts evidence rather than tab-death proof.
  // The two-slot live check (2026-08-08) showed where that lie lands: an
  // UNAVAILABLE owner's rows carried no lock, the unified sidebar routed
  // them to a LIVE tab, and the tile dialed a dead host forever - an
  // eternal spinner instead of the locked published copy. The 2026-07-14
  // incident's protection is untouched: it lives in the EMPTY-directory
  // arm above ("host-starting"), never here.
  //
  // A `busy` host is still reachable here, and stays reachable through the
  // reason: the shell publishes it as dialable, so `hostUnavailability`
  // answers `null` and only the badge softens. The lock and the clone CTA
  // follow from "unreachable" alone.
  //
  // But "not dialable" is not one fact, and this hook is what turns it into
  // a dead tile — a banner, and for terminals a "permanently closed"
  // notification. So it gates on the REASON, and only the reason that is
  // actually evidence about the host.
  const hostLabel = hostNameFromLabel(entry.label, hostId);
  const hostKind = entry.kind;
  const unavailability = hostUnavailability(entry);
  if (unavailability === null) {
    return {
      status: "reachable",
      hostLabel,
      unavailability: null,
      basis: "directory",
      hostKind,
    };
  }
  // A live E2E session is firsthand proof the host is up, and it outranks a
  // cloud verdict reached minutes ago through a different leg. Without this
  // the directory could kill the surfaces of a host this client is actively
  // talking to.
  if (hasReadySession) {
    return {
      status: "reachable",
      hostLabel,
      unavailability: null,
      basis: "directory",
      hostKind,
    };
  }
  if (unavailability === "indeterminate") {
    // The cloud could not read liveness. That is not evidence, and the cost
    // of guessing is asymmetric: guessing "dead" replaces a working chat
    // with a Clone offer and fires a terminal-closed notification, while
    // guessing "alive" costs a dial that fails recoverably. Fall through to
    // the live render path, exactly as the no-directory arm above does for
    // the same reason.
    return {
      status: "reachable",
      hostLabel,
      unavailability: null,
      basis: "directory",
      hostKind,
    };
  }
  // `offline`: this client cannot open a session, which is what the
  // tab-open gate exists to decide. The reason travels with the verdict.
  return {
    status: "unreachable",
    hostLabel,
    unavailability,
    basis: "directory",
    hostKind,
  };
}
