import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { waitForShellEnvRead } from "@/components/settings/panels/shell/wait-for-shell-env-read";
import type {
  ConfigShellProbeResponse,
  ConfigShellSetRequestV10,
} from "@traycer/protocol/host/config/index";
import type { ITraycerCli } from "@traycer-clients/shared/platform/runner-host";
import { runnerMutationKeys, runnerQueryKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useRunnerTraycerEnvOverrideDeleteMutation } from "@/hooks/runner/use-runner-traycer-env-override-delete-mutation";
import { useRunnerTraycerEnvOverrideListQuery } from "@/hooks/runner/use-runner-traycer-env-override-list-query";
import { useRunnerTraycerEnvOverrideSetMutation } from "@/hooks/runner/use-runner-traycer-env-override-set-mutation";
import { useRunnerTraycerShellConfigAddMutation } from "@/hooks/runner/use-runner-traycer-shell-add-mutation";
import { useRunnerTraycerShellConfigQuery } from "@/hooks/runner/use-runner-traycer-shell-config-query";
import { useRunnerTraycerShellConfigRemoveMutation } from "@/hooks/runner/use-runner-traycer-shell-remove-mutation";
import { useRunnerTraycerShellConfigResetMutation } from "@/hooks/runner/use-runner-traycer-shell-config-reset-mutation";
import { useRunnerTraycerShellConfigSetMutation } from "@/hooks/runner/use-runner-traycer-shell-config-set-mutation";
import { useRunnerTraycerShellRevertArgsMutation } from "@/hooks/runner/use-runner-traycer-shell-revert-args-mutation";
import { useRunnerTraycerShellListQuery } from "@/hooks/runner/use-runner-traycer-shell-list-query";
import type {
  ShellConfigController,
  ShellCommandCallbacks,
  ShellProbeSource,
} from "@/components/settings/panels/shell/shell-config-controller";

/**
 * "Add a shell" validation through the local CLI bridge: this machine's fs,
 * this machine's file dialog, keyed by the bridge instance so it can never
 * share a cache slot with a per-host RPC probe of the same path.
 */
export function bridgeShellProbeSource(
  traycerCli: ITraycerCli,
): ShellProbeSource {
  return {
    queryKeyFor: (path: string): QueryKey =>
      runnerQueryKeys.traycerShellProbe(traycerCli, path),
    // The bridge crosses an IPC channel with no cancellation of its own, so
    // the signal is accepted and dropped. Keeping the parameter means the two
    // sources stay interchangeable behind one query-options builder.
    probe: (
      path: string,
      _signal: AbortSignal | undefined,
    ): Promise<ConfigShellProbeResponse> => traycerCli.shellProbe({ path }),
    // This machine's dialog naming this machine's paths: the fallback only
    // ever describes the local host, so the native picker stays offered.
    pickProgramFile: traycerCli.pickShellProgramFile,
  };
}

/**
 * The Shell panel over the local CLI bridge — the local-host fallback.
 *
 * Mount only when `localConfigFallbackReason` permits it for this computer's
 * host, stopped or predating the methods — and there the on-disk store the CLI
 * reads is the very config that host loads.
 */
export function useBridgeShellConfigController(props: {
  readonly traycerCli: ITraycerCli;
}): ShellConfigController {
  const { traycerCli } = props;
  const configQuery = useRunnerTraycerShellConfigQuery();
  const shellListQuery = useRunnerTraycerShellListQuery();
  const envListQuery = useRunnerTraycerEnvOverrideListQuery();
  const setMutation = useRunnerTraycerShellConfigSetMutation();
  const resetMutation = useRunnerTraycerShellConfigResetMutation();
  const addMutation = useRunnerTraycerShellConfigAddMutation();
  const removeMutation = useRunnerTraycerShellConfigRemoveMutation();
  const revertMutation = useRunnerTraycerShellRevertArgsMutation();
  const envSetMutation = useRunnerTraycerEnvOverrideSetMutation();
  const envDeleteMutation = useRunnerTraycerEnvOverrideDeleteMutation();
  const queryClient = useQueryClient();

  // As on the RPC path, put both writes in one mutation. Closing Settings
  // detaches the observer and could otherwise skip deleting the old key.
  const envRenameMutation = useMutation<
    void,
    Error,
    {
      readonly oldKey: string;
      readonly newKey: string;
      readonly value: string | null;
    }
  >({
    mutationKey: runnerMutationKeys.traycerEnvOverrideRename(),
    mutationFn: async (rename) => {
      await traycerCli.envOverrideSet({
        key: rename.newKey,
        value: rename.value,
      });
      // Create first, then drop, so a failed delete leaves a harmless duplicate
      // rather than a lost value.
      if (rename.oldKey.length === 0) return;
      await traycerCli.envOverrideDelete({ key: rename.oldKey });
    },
    // SETTLED, not success. A rename is two writes: if the set lands and the
    // delete rejects, the store now holds BOTH keys while the editor still
    // shows neither change - invalidating only on success leaves that stale
    // view sitting over a config the host will actually read.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.traycerEnvOverrideList(traycerCli),
      });
    },
    onError: (error) => {
      toastFromRunnerError(error, "Failed to rename env override");
    },
  });

  const probeSource = useMemo(
    () => bridgeShellProbeSource(traycerCli),
    [traycerCli],
  );

  // Invalidation starts the post-write read; success means that read has also
  // finished, including when structural sharing retains the original array.
  const afterEnvRead = (
    callbacks: ShellCommandCallbacks,
  ): ShellCommandCallbacks => ({
    onSuccess: () => {
      void waitForShellEnvRead(
        queryClient,
        runnerQueryKeys.traycerEnvOverrideList(traycerCli),
      ).then(callbacks.onSuccess, callbacks.onError);
    },
    onError: callbacks.onError,
  });

  return {
    config: configQuery.data,
    configError: configQuery.error ?? envListQuery.error,
    retryConfig: () => {
      void configQuery.refetch();
      void envListQuery.refetch();
    },
    shells: shellListQuery.data ?? [],
    refreshShells: () => {
      void shellListQuery.refetch();
    },
    shellsRefreshing: shellListQuery.isFetching,
    overrides: envListQuery.data ?? [],
    shellPending:
      setMutation.isPending ||
      resetMutation.isPending ||
      addMutation.isPending ||
      removeMutation.isPending ||
      revertMutation.isPending,
    envPending:
      envListQuery.data === undefined ||
      envListQuery.isError ||
      envSetMutation.isPending ||
      envDeleteMutation.isPending ||
      envRenameMutation.isPending,
    probeSource,
    setShell: (request: ConfigShellSetRequestV10, callbacks) =>
      setMutation.mutate({ path: request.path, args: request.args }, callbacks),
    resetShell: (callbacks) => resetMutation.mutate(undefined, callbacks),
    addShell: (path, callbacks) => addMutation.mutate({ path }, callbacks),
    removeShell: (path, callbacks) =>
      removeMutation.mutate({ path }, callbacks),
    revertShellArgs: (path, callbacks) =>
      revertMutation.mutate({ path }, callbacks),
    setEnv: (entry, callbacks) =>
      envSetMutation.mutate(entry, afterEnvRead(callbacks)),
    setEnvAsync: async (entry) => {
      await envSetMutation.mutateAsync(entry);
    },
    renameEnv: (rename, callbacks) =>
      envRenameMutation.mutate(rename, afterEnvRead(callbacks)),
    deleteEnv: (key, callbacks) =>
      envDeleteMutation.mutate({ key }, afterEnvRead(callbacks)),
  };
}
