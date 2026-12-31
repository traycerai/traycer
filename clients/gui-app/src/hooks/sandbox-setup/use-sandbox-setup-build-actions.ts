import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSetupApproval } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";

export interface UseSetupBuildInput {
  readonly buildId: string;
  readonly turnOnCount: number;
}

/** The writes that start, end and choose a setup's image. */
export function useSandboxSetupBuildActions(environmentId: string) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const capturePress = () => {
    if (auth === null) throw new Error("Sign in to rebuild setup.");
    return { auth, cloud: auth.environmentCloud() };
  };
  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  };
  const rebuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "rebuild"),
    mutationFn: async (approval: SandboxSetupApproval, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.rebuildSandboxSetup(
        environmentId,
        approval,
      );
      // What is shown is the reads' to decide: a write's answer, a missing
      // route included, is only a failed save.
      if (result.kind !== "ok") throw new Error("Could not rebuild setup.");
    },
    onSuccess: invalidate,
  });
  const cancelBuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "cancel-build"),
    mutationFn: async (approval: SandboxSetupApproval, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.cancelSandboxSetupBuild(
        environmentId,
        approval,
      );
      // A conflict is no failure: the build had ended, or another setup was
      // saved, and reading again shows which.
      const conflict = result.kind === "refused" && result.status === 409;
      if (result.kind !== "ok" && !conflict)
        throw new Error("Could not cancel the build.");
    },
    onSuccess: invalidate,
  });
  const useBuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "use-build"),
    // The id of the version it saved, which runs the chosen build's setup.
    mutationFn: async (input: UseSetupBuildInput, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return null;
      const result = await pressed.auth.selectSandboxSetupBuild(
        environmentId,
        input.buildId,
        input.turnOnCount,
      );
      if (result.kind !== "ok") throw new Error("Could not use this setup.");
      return result.value.versionId;
    },
    onSuccess: invalidate,
  });
  return { rebuild, cancelBuild, useBuild };
}
