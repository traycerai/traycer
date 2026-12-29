import { useEffect, useEffectEvent } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { settledEnsureFailure } from "@/lib/host/host-ensure-failure";
import {
  runnerMutationKeys,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import { create } from "zustand";
import {
  HOST_LOGIN_ITEM_APPROVAL_REQUIRED,
  type HostStartStatus,
  type IHostManagement,
  type MutationOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useHostBinding } from "@/lib/host";
import { hostAppVersionFromDirectoryEntry } from "@/lib/host/version-skew-copy";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

export interface HostStartTarget {
  readonly hostId: string | null;
  readonly lastVersion: string | null;
}

// The update card can unmount when the host goes offline during installation.
// Keep the offer in the window that requested the update.
export const useHostStartFailure = create<
  | (HostStartTarget & {
      readonly id: number;
      readonly status: HostStartStatus;
      readonly mode: "offer" | "dismissed" | "recheck";
    })
  | null
>(() => null);
let observationId = 0;

function advanceObservation() {
  return ++observationId;
}

function clearHostStartFailure(reason: "removed" | "reachable") {
  // A live process can still need permission for its next launch.
  if (
    reason === "reachable" &&
    useHostStartFailure.getState()?.status.state === "running"
  )
    return;
  // Ignore any outage probe that was still in flight when the host returned or was removed.
  advanceObservation();
  useHostStartFailure.setState(null, true);
}

export function reopenHostStart(hostId: string) {
  const current = useHostStartFailure.getState();
  if (current?.mode !== "dismissed" || current.hostId !== hostId) return;
  useHostStartFailure.setState(
    { ...current, id: advanceObservation(), mode: "recheck" },
    true,
  );
}

export async function handleHostRestartFailure(
  management: IHostManagement | null,
  target: HostStartTarget,
  error: Error,
): Promise<void> {
  if (!(await showHostStartFailure(management, target, "start"))) {
    toastFromRunnerError(error, "Couldn't restart host");
  }
}

async function showHostStartFailure(
  management: IHostManagement | null,
  target: HostStartTarget,
  evidence: "start" | "unknown",
): Promise<boolean> {
  if (!management?.getHostStartStatus || !management.startStoppedHost)
    return false;
  const id = advanceObservation();
  const status = await management.getHostStartStatus().catch(() => null);
  return presentFailure(id, target, status, evidence);
}

function presentFailure(
  id: number,
  target: HostStartTarget,
  status: HostStartStatus | null,
  evidence: "start" | "unknown",
): boolean {
  if (!status || id !== observationId) return false;
  if (
    status.reason !== "requires-approval" &&
    (status.state !== "stopped" || (evidence === "unknown" && !status.reason))
  )
    return false;
  useHostStartFailure.setState({ ...target, status, id, mode: "offer" }, true);
  return true;
}

function startEvidence(
  outcome: MutationOutcome<unknown>,
): "start" | "unknown" | null {
  if (outcome.kind === "installed-not-converged") return "start";
  if (outcome.kind !== "failed") return null;
  return failureEvidence(outcome.errorCode);
}

function failureEvidence(code: string | null): "start" | "unknown" | null {
  switch (code) {
    case HOST_LOGIN_ITEM_APPROVAL_REQUIRED.code:
    case "E_HOST_FALLBACK_DISABLED":
    case "E_SERVICE_INSTALL_FAILED":
    case "E_SERVICE_CONTROL_FAILED":
      return "start";
    case null:
      return "unknown";
    default:
      return null;
  }
}

// The live entry disappears while the host is stopped. Only use a retained
// registry row or handshake that belongs to this Mac's last known identity.
export function useLocalStartTarget() {
  const directory = useHostBinding()?.directory;
  return (): HostStartTarget => {
    const hostId = directory?.getLocalHostId() ?? null;
    if (!directory || !hostId) return { hostId, lastVersion: null };
    const refusal = useSelectionAuthorityStore
      .getState()
      .leases.find((lease) => lease.hostId === hostId)?.dead;
    const lastVersion =
      directory.getLocalEntry()?.version ??
      (refusal?.reason === "incompatible"
        ? refusal.detail.hostVersion
        : null) ??
      hostAppVersionFromDirectoryEntry(directory.findById(hostId));
    return { hostId, lastVersion };
  };
}

export function useLocalUpdateRecovery() {
  const readTarget = useLocalStartTarget();
  return async <T>(
    management: IHostManagement,
    operation: () => Promise<MutationOutcome<T>>,
  ): Promise<MutationOutcome<T>> => {
    if (!management.getHostStartStatus) return operation();
    const target = readTarget();
    const outcome = await operation();
    const evidence = startEvidence(outcome);
    if (evidence !== null)
      await showHostStartFailure(management, target, evidence);
    return outcome;
  };
}

// Desktop can finish its launch attempt before this window mounts. A Retry
// issued by this window already handles the outcome in the mutation itself.
export function useHostLaunchRecovery() {
  const runner = useRunnerHost();
  const queryClient = useQueryClient();
  const readTarget = useLocalStartTarget();
  const { data } = useRunnerHostControllerStatusQuery();
  const failure = settledEnsureFailure(data, false);
  const reachable = data?.reachable;
  const removed = data?.removedByUser;
  const checkLaunch = useEffectEvent((code: string | null) => {
    const management = runner.hostManagement;
    const read = management?.getHostStartStatus;
    const evidence = failureEvidence(code);
    if (!management || !read || !evidence || useHostStartFailure.getState())
      return;
    if (
      queryClient.isMutating({
        mutationKey: runnerMutationKeys.hostConvergeReady(),
      })
    )
      return;
    const target = readTarget();
    const id = advanceObservation();
    void queryClient
      .fetchQuery(
        queryOptions({
          queryKey: runnerQueryKeys.hostStartStatus(
            management,
            "launch",
            target.hostId,
          ),
          queryFn: () => read(),
          retry: false,
          gcTime: 0,
          networkMode: "always",
        }),
      )
      .then(
        (status) => presentFailure(id, target, status, evidence),
        () => undefined,
      );
  });
  useEffect(() => {
    const subscription = runner.onLocalHostChange((snapshot) => {
      if (snapshot?.availability === "available" && snapshot.websocketUrl)
        clearHostStartFailure("reachable");
    });
    return () => subscription.dispose();
  }, [runner]);
  useEffect(() => {
    if (removed) clearHostStartFailure("removed");
    else if (reachable) clearHostStartFailure("reachable");
    else if (failure) checkLaunch(failure.code);
  }, [failure, reachable, removed]);
}
