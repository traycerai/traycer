import { useRunnerApplyStaged } from "@/hooks/runner/use-runner-apply-staged-mutation";
import { useUpdateHostVersionPolicy } from "@/hooks/auth/use-update-host-version-mutation";
import {
  hostPolicyWritable,
  useHostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { HOST_DESIRED_VERSION_LATEST } from "@traycer/protocol/host/version";
import type {
  ApplyStagedOk,
  MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";

export interface OlderHostUpdate {
  readonly update: () => void;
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
  const localUpdate = useRunnerApplyStaged();
  const remoteUpdate = useUpdateHostVersionPolicy(hostId, "inline");
  const route = useHostPolicyWriteRoute(hostId);
  const remoteWritable = hostPolicyWritable(route);
  const local = hostId === localHostId;
  const result = local
    ? describeLocalUpdate(localUpdate.data)
    : { localStatus: null, failure: null };
  const error = reportedSaveFailure(
    local ? localUpdate.error : remoteUpdate.error,
    "Couldn't update this host.",
  );
  let failure =
    error === null ? result.failure : { message: error.message, code: null };
  if (!local && !remoteWritable) {
    failure = {
      message:
        route.kind === "denied"
          ? "You don't have permission to update this sandbox."
          : "Couldn't check whether you can update this sandbox.",
      code: null,
    };
  }
  const remoteState =
    !local && entry !== null && isRemoteHostDirectoryEntry(entry)
      ? entry.remoteStatus.updateState
      : null;
  return {
    update: () => {
      if (local) {
        localUpdate.mutate({ trigger: "manual", force: false });
      } else {
        // Each host picks its newest on its own release line, as this
        // computer's apply does for itself.
        remoteUpdate.mutate({
          desiredVersion: HOST_DESIRED_VERSION_LATEST,
          updatePolicy: undefined,
          force: undefined,
        });
      }
    },
    pending: local ? localUpdate.isPending : remoteUpdate.isPending,
    writable: local || remoteWritable,
    remotePending: remoteState === "pending",
    remoteRequired: remoteState === "required",
    // The registry can acknowledge a request for the newest version before
    // the host resolves a target. Its directory row may never say "pending".
    remoteRequested: !local && remoteWritable && remoteUpdate.isSuccess,
    localStatus: result.localStatus,
    failure,
  };
}

function describeLocalUpdate(
  outcome: MutationOutcome<ApplyStagedOk> | undefined,
): Pick<OlderHostUpdate, "localStatus" | "failure"> {
  if (outcome === undefined) return { localStatus: null, failure: null };
  if (outcome.kind === "busy" || outcome.kind === "deferred") {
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
