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
  /** A host missing from `directory` says nothing (`useHostListingUnsettled`). */
  readonly listingUnsettled: boolean;
}): HostReachability {
  const {
    hostId,
    directory,
    directoryLoading,
    hasReadySession,
    poolRestartExpected,
    listingUnsettled,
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
  const entry = directory.find((e) => e.hostId === hostId);
  // Nobody has said what computers this account has, so a missing one is
  // neither starting nor gone. The directory keeps asking until it knows.
  if (listingUnsettled && entry === undefined) {
    return {
      status: "checking",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    };
  }
  // An empty directory cannot yet establish reachability.
  if (directory.length === 0) {
    return {
      status: "host-starting",
      hostLabel: UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    };
  }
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
  // A local row without its endpoint represents a host still starting.
  if (isLocalHostBootingEntry(entry)) {
    return {
      status: "host-starting",
      hostLabel: hostNameFromLabel(entry.label, hostId),
      unavailability: null,
      basis: "directory",
      hostKind: "local",
    };
  }
  // Reachability follows the directory unavailability reason.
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
