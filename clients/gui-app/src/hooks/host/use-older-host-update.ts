import { useRunnerApplyStaged } from "@/hooks/runner/use-runner-apply-staged-mutation";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useUpdateHostVersionPolicy } from "@/hooks/auth/use-update-host-version-mutation";
import {
  hostPolicyWritable,
  useHostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  hostDirectoryEntryNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { getHostRepairVersion } from "@/lib/host/host-repair-version";
import { isWebApp } from "@/lib/mobile-app";
import { HOST_DESIRED_VERSION_LATEST } from "@traycer/protocol/host/version";
import type {
  ApplyStagedOk,
  MutationOutcome,
  OlderHostUpdateState,
} from "@traycer-clients/shared/platform/runner-host";

import { olderHostWork } from "@/lib/host/older-host-work";

const UPDATE_STATE_COPY = {
  "check-failed": "Couldn't check for updates. The app tries again on its own.",
  "no-update":
    "No update is available for this computer yet. The app checks again on its own.",
} as const;

export interface OlderHostUpdate {
  readonly update: () => void;
  /** Ends the work that holds this computer's update back; `null` without any. */
  readonly stopWork: {
    readonly state: Extract<OlderHostUpdateState, { kind: "host-busy" }>;
    readonly label: string;
    readonly update: () => void;
  } | null;
  readonly pending: boolean;
  /**
   * Whether this person may dispatch it: this machine's own host always, any
   * other through the version-policy write, under the verdict the Auto-update
   * switch takes.
   */
  readonly writable: boolean;
  readonly remotePending: boolean;
  readonly remoteRequired: boolean;
  readonly remoteRequested: boolean;
  /** When set, replaces the web update button for a computer below the floor. */
  readonly repairNotice: "manual" | "offline" | "check-in" | null;
  readonly localStatus: string | null;
  readonly failure: {
    readonly message: string;
    readonly code: string | null;
  } | null;
}

/** Neither update path opens an authenticated connection to the old host. */
export function useOlderHostUpdate(hostId: string): OlderHostUpdate {
  const localHostId = useReactiveLocalHostId();
  const entry = useHostDirectoryEntry(hostId);
  const remoteUpdate = useUpdateHostVersionPolicy(hostId, "inline");
  const route = useHostPolicyWriteRoute(hostId);
  const remoteWritable = hostPolicyWritable(route);
  const local = hostId === localHostId;
  const localUpdate = useLocalHostUpdate(local);
  const error = reportedSaveFailure(
    local ? localUpdate.error : remoteUpdate.error,
    "Couldn't update this host.",
  );
  let failure =
    error === null
      ? localUpdate.failure
      : { message: error.message, code: null };
  if (!local && !remoteWritable) {
    failure = {
      message:
        route.kind === "denied"
          ? "You don't have permission to update this sandbox."
          : "Couldn't check whether you can update this sandbox.",
      code: null,
    };
  }
  // The registry can acknowledge a request for the newest version before
  // the host resolves a target. Its directory row may never say "pending".
  const remoteRequested = !local && remoteWritable && remoteUpdate.isSuccess;
  const { desiredVersion, confirmAppUpdates, ...remoteStatus } =
    remoteUpdateDetails(
      !local && entry !== null && isRemoteHostDirectoryEntry(entry)
        ? entry
        : null,
      remoteRequested ? remoteUpdate.variables.desiredVersion : undefined,
    );
  return {
    update: () => {
      if (local) {
        localUpdate.run(false);
      } else {
        if (
          confirmAppUpdates &&
          !window.confirm(
            "Update this computer now?\n\nFirst update the Traycer desktop and phone apps you use with this computer. Older apps will no longer connect to it.",
          )
        )
          return;
        remoteUpdate.mutate({
          desiredVersion,
          updatePolicy: undefined,
          force: undefined,
        });
      }
    },
    stopWork: localUpdate.stopWork,
    pending: local ? localUpdate.pending : remoteUpdate.isPending,
    writable: local || remoteWritable,
    ...remoteStatus,
    remoteRequested,
    localStatus: localUpdate.localStatus,
    failure,
  };
}

function isPersonalComputer(entry: RemoteHostDirectoryEntry): boolean {
  return entry.sandbox === null && entry.owner?.kind !== "team";
}

function remoteUpdateDetails(
  entry: RemoteHostDirectoryEntry | null,
  requestedVersion: string | null | undefined,
) {
  const state = entry?.remoteStatus.updateState;
  const remotePending = state === "pending";
  const remoteRequired = state === "required";
  const belowFloor =
    entry !== null &&
    hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION);
  let desiredVersion: string = belowFloor
    ? MINIMUM_HOST_VERSION
    : HOST_DESIRED_VERSION_LATEST;
  let repairNotice: OlderHostUpdate["repairNotice"] = null;
  let confirmAppUpdates = false;
  // Older releases compare "latest" as zero. Only a published number can
  // ask them to cross the compatibility floor.
  if (isWebApp() && entry !== null && isPersonalComputer(entry) && belowFloor) {
    const version = getHostRepairVersion();
    if (version !== null) {
      desiredVersion = version;
      // Host 2.0 stops accepting the previous desktop and phone apps. The
      // registry reports the host version, not the apps that still use it.
      confirmAppUpdates =
        entry.remoteStatus.appVersion?.startsWith("1.") === true &&
        version.startsWith("2.");
    }
    if (remotePending || (version !== null && requestedVersion === version)) {
      repairNotice =
        entry.remoteStatus.connectivity === "offline" ? "offline" : "check-in";
    } else if (version === null) {
      repairNotice = "manual";
    }
  }
  return {
    desiredVersion,
    confirmAppUpdates,
    remotePending,
    remoteRequired,
    repairNotice,
  };
}

/** `local`: whether the host in question is this computer's. */
function useLocalHostUpdate(local: boolean) {
  const apply = useRunnerApplyStaged();
  const status = useRunnerHostControllerStatusQuery();
  const state = local ? (status.data?.olderHostUpdate ?? null) : null;
  const run = (force: boolean) => apply.mutate({ trigger: "manual", force });
  const stopping = apply.isPending && apply.variables.force;
  return {
    run,
    pending: apply.isPending,
    error: apply.error,
    stopWork:
      state?.kind === "host-busy" && state.activity !== "idle"
        ? {
            state,
            label: olderHostWork(state.activity).button,
            update: () => run(true),
          }
        : null,
    ...(stopping
      ? { localStatus: "Stopping work to update this computer…", failure: null }
      : describeLocalUpdate(local ? apply.data : undefined, state)),
  };
}

function describeLocalUpdate(
  outcome: MutationOutcome<ApplyStagedOk> | undefined,
  state: OlderHostUpdateState | null,
): Pick<OlderHostUpdate, "localStatus" | "failure"> {
  // The app goes on trying after this request was answered, also on a surface
  // that did not ask, so its state is the newer word.
  if (state?.kind === "failed") {
    return {
      localStatus: null,
      failure: { message: state.message, code: state.errorCode },
    };
  }
  if (state?.kind === "host-busy") {
    return {
      localStatus:
        state.activity === "idle"
          ? "This computer will update shortly."
          : olderHostWork(state.activity).status,
      failure: null,
    };
  }
  if (state !== null) {
    return { localStatus: UPDATE_STATE_COPY[state.kind], failure: null };
  }
  if (outcome === undefined) return { localStatus: null, failure: null };
  if (outcome.kind === "busy") {
    return { localStatus: olderHostWork(null).status, failure: null };
  }
  if (outcome.kind === "deferred") {
    return { localStatus: outcome.message, failure: null };
  }
  if (outcome.kind === "ok") {
    let localStatus = "No host update was installed.";
    if (outcome.value.applied) {
      localStatus = outcome.value.runningActivated
        ? "Host updated."
        : "Update installed. The host still needs to restart.";
    } else if (outcome.value.runningActivated) {
      // Apply can activate already-placed bytes. Its ordinary no-op result
      // also reports a reachable host here, so discovery still owns the version.
      localStatus = "Host is running. Checking its version.";
    }
    return { localStatus, failure: null };
  }
  return {
    localStatus: null,
    failure: {
      message: outcome.message,
      code: outcome.kind === "failed" ? outcome.errorCode : null,
    },
  };
}
