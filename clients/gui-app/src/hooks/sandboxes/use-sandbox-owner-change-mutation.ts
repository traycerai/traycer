import { useCallback } from "react";
import {
  hashKey,
  useQueryClient,
  type Mutation,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  TEAM_TRANSFER_SANDBOX_DISCLOSURE_HASH,
  TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION,
} from "@traycer/protocol/host/environment/team-transfer-disclosure";
import {
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_OWNER_CHANGE_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_STALE_GENERATION,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxOwnershipConfirmRequest,
  type SandboxOwnershipPreviewRequest,
} from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxOwnershipFetchResult,
  SandboxOwnershipStep,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import {
  SANDBOX_CONTROL_UNREACHED,
  sandboxFailureMessage,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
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
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * A Give or a Take back as the person confirmed it, with the sharing
 * generation they saw. `unavailableLine` is what the caller shows when the
 * server says the change cannot happen now: the computer's own line for its
 * dialog. A Give names its team as the card names it while it runs.
 */
export type SandboxOwnerChange =
  | {
      readonly direction: "give";
      readonly observedSharingGeneration: number;
      readonly targetEnvironmentId: string;
      readonly teamLabel: string;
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

/**
 * Between two sends of a change the server answered `pending`, or whose
 * answer was lost. Every send moves the change on, and the server alone
 * decides when it ends, so nothing here bounds how long it is followed.
 */
export const OWNER_CHANGE_FOLLOW_INTERVAL_MS = 2_000;

const OWNER_CHANGE_METHOD = "sandboxes.ownership";

/**
 * A change the server refused with one of its own codes, or whose confirm
 * answered in a way this build cannot read: the one failure the card says
 * was not finished. Any other failure is said only where it was pressed.
 */
export class SandboxOwnerChangeNotFinishedError extends Error {}

/** The codes the server answers an owner change with (G-INTERFACE §7.4). */
const OWNER_CHANGE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  SANDBOX_REFUSAL_CODE_OWNER_CHANGE_UNAVAILABLE,
  SANDBOX_REFUSAL_CODE_STALE_GENERATION,
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
]);

/**
 * Changes one sandbox's owner through the server
 * (`/api/sandboxes/:id/ownership`):
 * the preview first, then the confirm, sent again while it answers `pending`
 * or its answer is lost, and only while the sign-in that pressed holds: each
 * send goes out on that sign-in or not at all. An answer this build cannot
 * read ends the change as not finished. The server stops the sandbox before
 * its owner changes; nothing here stops or starts it. Bound to the sandbox at
 * hook level, so a re-render cannot re-point a change already in flight.
 * Settling refreshes the host list and the sandbox list under it, ownership
 * reads and the team's computers.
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
      failedOnPress(write, OWNER_CHANGE_METHOD, null, async () => {
        if (binding === null) throw new Error("Sign in again to try that.");
        const { auth } = binding;
        const send = (
          step: SandboxOwnershipStep,
        ): Promise<SandboxOwnershipFetchResult> =>
          sendOnPress(write, OWNER_CHANGE_METHOD, null, () =>
            auth.runSandboxOwnership(step),
          );
        const preview = await send({
          kind: "preview",
          sandboxId,
          request: previewRequest(change),
        });
        // Nothing that could change the owner has been sent: a preview with
        // no answer this build reads says the server was not reached.
        if (preview.kind === "unreadable")
          throw new Error(SANDBOX_CONTROL_UNREACHED);
        if (preview.kind !== "ok")
          throw failureOf(preview, change.unavailableLine);
        const confirm: SandboxOwnershipStep = {
          kind: "confirm",
          sandboxId,
          request: confirmRequest(change),
        };
        for (;;) {
          const answer = await send(confirm);
          if (answer.kind === "ok" && answer.outcome === "done") return;
          // A lost answer may have moved the change on: the same body is
          // sent again, as for `pending`. Nothing else is followed.
          const followed =
            answer.kind === "network-error" ||
            (answer.kind === "ok" && answer.outcome === "pending");
          if (!followed) throw failureOf(answer, change.unavailableLine);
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
 * A failed step's error. A change the server says cannot happen now, and a
 * confirm answered with something this build cannot read, are the caller's
 * own line; the sandbox codes it shares with the lifecycle verbs keep their
 * words. Only the server's owner change codes and an unreadable answer are
 * not finished.
 */
function failureOf(
  result: SandboxOwnershipFetchResult,
  unavailableLine: string,
): Error {
  switch (result.kind) {
    case "ok":
    case "unreadable":
      return new SandboxOwnerChangeNotFinishedError(unavailableLine);
    case "refused": {
      if (!OWNER_CHANGE_REFUSAL_CODES.has(result.code))
        return new Error(sandboxFailureMessage(result));
      return new SandboxOwnerChangeNotFinishedError(
        result.code === SANDBOX_REFUSAL_CODE_OWNER_CHANGE_UNAVAILABLE ||
          result.code === SANDBOX_REFUSAL_CODE_STALE_GENERATION
          ? unavailableLine
          : sandboxFailureMessage(result),
      );
    }
    case "unauthorized":
    case "network-error":
      return new Error(sandboxFailureMessage(result));
  }
}

/** What the card shows of the latest Give this account sent for a sandbox. */
export type SandboxGiveShown =
  | { readonly kind: "giving"; readonly teamLabel: string }
  | { readonly kind: "not_finished"; readonly teamLabel: string };

/**
 * The computer's lines for a sandbox's Give, read from the change itself: it
 * runs on after its dialog closes, and the sandbox's own reads do not say it.
 */
export function useSandboxGiveShown(
  sandboxId: string | null,
): SandboxGiveShown | null {
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const key =
    sandboxId === null
      ? null
      : hashKey(sandboxMutationKeys.ownerChange(sandboxId));
  const predicate = useCallback(
    (mutation: Mutation) => {
      const context = mutation.state.context;
      return (
        key !== null &&
        hashKey(mutation.options.mutationKey ?? []) === key &&
        typeof context === "object" &&
        context !== null &&
        "userId" in context &&
        context.userId === userId
      );
    },
    [key, userId],
  );
  const select = useCallback(
    (mutation: Mutation) => ({
      order: mutation.mutationId,
      status: mutation.state.status,
      notFinished:
        mutation.state.error instanceof SandboxOwnerChangeNotFinishedError,
      teamLabel: giveTeamLabel(mutation.state.variables),
    }),
    [],
  );
  const changes = useMutationStateOf({ predicate }, select);
  const latest = changes.reduce<(typeof changes)[number] | null>(
    (newest, entry) =>
      newest === null || entry.order > newest.order ? entry : newest,
    null,
  );
  if (latest === null || latest.teamLabel === null) return null;
  if (latest.status === "pending")
    return { kind: "giving", teamLabel: latest.teamLabel };
  // Any other failure is its dialog's to say.
  if (latest.status === "error" && latest.notFinished)
    return { kind: "not_finished", teamLabel: latest.teamLabel };
  return null;
}

/** The team a Give's variables name; null for a Take back. */
function giveTeamLabel(variables: unknown): string | null {
  if (typeof variables !== "object" || variables === null) return null;
  const direction: unknown = Reflect.get(variables, "direction");
  const teamLabel: unknown = Reflect.get(variables, "teamLabel");
  return direction === "give" && typeof teamLabel === "string"
    ? teamLabel
    : null;
}
