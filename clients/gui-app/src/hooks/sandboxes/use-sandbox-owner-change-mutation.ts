import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  TEAM_TRANSFER_SANDBOX_DISCLOSURE_HASH,
  TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import {
  SANDBOX_REFUSAL_CODE_OWNER_CHANGE_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_STALE_GENERATION,
  type SandboxOwnershipConfirmRequest,
  type SandboxOwnershipPreviewRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxOwnershipFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import { sandboxFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { authQueryKeys, sandboxMutationKeys } from "@/lib/query-keys";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import { useRunnerHost } from "@/providers/use-runner-host";

/**
 * A Give or a Take back as the person confirmed it, with the sharing
 * generation they saw. `unavailableLine` is what the caller shows when the
 * server says the change cannot happen now: the computer's own line for its
 * dialog.
 */
export type SandboxOwnerChange =
  | {
      readonly direction: "give";
      readonly observedSharingGeneration: number;
      readonly targetEnvironmentId: string;
      readonly unavailableLine: string;
    }
  | {
      readonly direction: "take-back";
      readonly observedSharingGeneration: number;
      readonly unavailableLine: string;
    };

interface OwnerChangeContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the change started. */
  readonly userId: string | null;
}

/** Between two follow-ups of a change the server answered `pending`. */
export const OWNER_CHANGE_FOLLOW_INTERVAL_MS = 2_000;
/**
 * How long a pending change is followed before the dialog says it was not
 * finished: the server's Stop and owner write fit well inside it.
 */
export const OWNER_CHANGE_FOLLOW_LIMIT_MS = 5 * 60_000;

/**
 * Changes one sandbox's owner through the server
 * (`/api/sandboxes/:id/ownership`):
 * the preview first, then the confirm, sent again while it answers `pending`.
 * The server stops the sandbox before its owner changes; nothing here stops
 * or starts it. Bound to the sandbox at hook level, so a re-render cannot
 * re-point a change already in flight. Settling refreshes the host list, the
 * sandbox list, ownership reads and the team's computers.
 */
export function useSandboxOwnerChange(
  sandboxId: string,
): UseMutationResult<void, Error, SandboxOwnerChange, OwnerChangeContext> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    void,
    Error,
    SandboxOwnerChange,
    WritePress,
    OwnerChangeContext
  >(press, {
    mutationKey: sandboxMutationKeys.ownerChange(sandboxId),
    onMutate: (): OwnerChangeContext => ({
      directory: binding === null ? null : binding.directory,
      userId: signedInUserId(),
    }),
    mutationFn: (change, write) =>
      onWritePress(write, "sandboxes.ownership", null, async () => {
        if (binding === null) throw new Error("Sign in again to try that.");
        const { auth } = binding;
        const preview = await auth.runSandboxOwnership({
          kind: "preview",
          sandboxId,
          request: previewRequest(change),
        });
        throwIfRefused(preview, change.unavailableLine);
        const confirm = {
          kind: "confirm",
          sandboxId,
          request: confirmRequest(change),
        } as const;
        const followUntil = Date.now() + OWNER_CHANGE_FOLLOW_LIMIT_MS;
        for (;;) {
          const answer = await auth.runSandboxOwnership(confirm);
          throwIfRefused(answer, change.unavailableLine);
          if (answer.kind === "ok" && answer.outcome === "done") return;
          if (Date.now() >= followUntil)
            throw new Error(change.unavailableLine);
          await new Promise<void>((resolve) => {
            setTimeout(resolve, OWNER_CHANGE_FOLLOW_INTERVAL_MS);
          });
        }
      }),
    onSettled: (_data, _error, _variables, context) => {
      if (!settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnershipAll(),
      });
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.teamComputersAll(),
      });
    },
  });
  return useAccountFencedMutation(mutation);
}

function previewRequest(
  change: SandboxOwnerChange,
): SandboxOwnershipPreviewRequest {
  return change.direction === "give"
    ? {
        direction: "give",
        observedSharingGeneration: change.observedSharingGeneration,
        targetEnvironmentId: change.targetEnvironmentId,
      }
    : {
        direction: "take-back",
        observedSharingGeneration: change.observedSharingGeneration,
      };
}

function confirmRequest(
  change: SandboxOwnerChange,
): SandboxOwnershipConfirmRequest {
  if (change.direction === "take-back")
    return {
      direction: "take-back",
      observedSharingGeneration: change.observedSharingGeneration,
    };
  return {
    direction: "give",
    observedSharingGeneration: change.observedSharingGeneration,
    give: {
      targetEnvironmentId: change.targetEnvironmentId,
      disclosureVersion: TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION,
      disclosureHash: TEAM_TRANSFER_SANDBOX_DISCLOSURE_HASH,
    },
  };
}

/**
 * A change the server says cannot happen now is the caller's own line; the
 * sandbox codes it shares with the lifecycle verbs keep their words.
 */
function throwIfRefused(
  result: SandboxOwnershipFetchResult,
  unavailableLine: string,
): void {
  if (result.kind === "ok") return;
  if (
    result.kind === "refused" &&
    (result.code === SANDBOX_REFUSAL_CODE_OWNER_CHANGE_UNAVAILABLE ||
      result.code === SANDBOX_REFUSAL_CODE_STALE_GENERATION)
  )
    throw new Error(unavailableLine);
  throw new Error(sandboxFailureMessage(result));
}
