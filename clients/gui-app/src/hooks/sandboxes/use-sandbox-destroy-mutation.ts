import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useQueryClient,
  type UseMutationResult,
  type UseMutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxControlFailure,
  SandboxDestroyGuard,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { recordAnsweredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import {
  listedSandboxState,
  recordSandboxRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import {
  forgetEndedSandboxHost,
  recordEndedSandboxHost,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";

interface SandboxDestroyContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the destroy started. */
  readonly userId: string | null;
  /** The state it was listed in when Destroy was pressed; `null` if unlisted. */
  readonly pressedFrom: HostSandboxState | null;
}

interface SandboxDestroyOptions {
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  readonly runnerHost: IRunnerHost;
  readonly feedback: "toast" | "batch";
}

/**
 * `"offline"` restricts batch removal strictly to offline non-automation
 * sandboxes (`stopped` | `failed`, never `suspended`); `"idle"` admits
 * `suspended` | `stopped` | `failed`.
 */
export type SandboxDestroyBatchGuard = "idle" | "offline";

/** A batch retry retains its idle/offline constraint and confirming account. */
export type SandboxDestroyRequest = void | {
  readonly idleOnly: true;
  readonly startedBy: string | null;
  readonly guard?: SandboxDestroyBatchGuard | undefined;
  readonly snapshot?: ReadonlyMap<string, SandboxSummary> | undefined;
};

export class SandboxDestroySkippedError extends Error {
  constructor(reason: "idle" | "authority") {
    super(
      reason === "idle"
        ? "no longer idle, left as it is"
        : "no longer available to destroy, left as it is",
    );
    this.name = "SandboxDestroySkippedError";
  }
}

/**
 * `DELETE /api/sandboxes/:id`, scoped to one sandbox (bound at hook
 * level, so a re-render cannot re-point a destroy already in flight). Final:
 * the disk goes with it, which the confirmation at the call site says. A
 * `202` (still destroying) is success too: the row says `destroying` until
 * the list drops it.
 *
 * Resolves to whether the row is gone (`200`, or `404 sandbox_not_found`);
 * `false` for a `202`, the row still `destroying`.
 *
 * The destroy is recorded as the viewer's before it is sent, since the host's
 * session can end before the answer lands; a failed one is forgotten.
 *
 * Success refreshes the host list, the sandbox list and the selection fleet,
 * for the reason `useDeregisterHostFromAccount` refreshes all three: the whole
 * visible effect is the row's absence. A caller's per-call callbacks run only
 * for the account that started the destroy, as the hook's own do.
 */
export function useSandboxDestroy(
  sandbox: Pick<SandboxSummary, "id" | "hostId" | "displayName">,
): UseMutationResult<
  boolean,
  Error,
  SandboxDestroyRequest,
  SandboxDestroyContext
> {
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    boolean,
    Error,
    SandboxDestroyRequest,
    WritePress,
    SandboxDestroyContext
  >(
    press,
    sandboxDestroyMutationOptions(sandbox, {
      binding,
      queryClient,
      runnerHost,
      feedback: "toast",
    }),
  );
  return useAccountFencedMutation(mutation);
}

function destroyGuardFor(request: SandboxDestroyRequest): SandboxDestroyGuard {
  if (request === undefined) return false;
  return request.guard === "offline" ? "offline" : true;
}

const DESTROY_METHOD = "sandboxes.destroy";

/** Shared per-row state; the batch owns its feedback and refreshes together. */
export function sandboxDestroyMutationOptions(
  sandbox: Pick<SandboxSummary, "id" | "hostId" | "displayName">,
  { binding, queryClient, runnerHost, feedback }: SandboxDestroyOptions,
): Omit<
  UseMutationOptions<
    boolean,
    Error,
    SandboxDestroyRequest,
    SandboxDestroyContext
  >,
  "mutationFn"
> & {
  /** Sent on `write`, the sign-in of the press that asked for it. */
  readonly mutationFn: (
    request: SandboxDestroyRequest,
    write: WritePress,
  ) => Promise<boolean>;
} {
  const sandboxId = sandbox.id;
  return {
    mutationKey: sandboxMutationKeys.destroy(sandboxId),
    onMutate: (request): SandboxDestroyContext => {
      const userId =
        request === undefined ? signedInUserId() : request.startedBy;
      return {
        directory: binding === null ? null : binding.directory,
        userId,
        pressedFrom: listedSandboxState(
          queryClient,
          binding,
          sandboxId,
          userId,
        ),
      };
    },
    mutationFn: (request, write) =>
      failedOnPress(
        write,
        DESTROY_METHOD,
        "Couldn't destroy the sandbox.",
        async (): Promise<boolean> => {
          if (binding === null) {
            throw new Error("Sign in to destroy this sandbox.");
          }
          const startedFor =
            request === undefined ? signedInUserId() : request.startedBy;
          const target =
            request === undefined
              ? sandbox
              : await readIdleDestroyTarget({
                  auth: binding.auth,
                  sandboxId,
                  startedBy: request.startedBy,
                  guard: request.guard ?? "idle",
                  snapshot: request.snapshot,
                });
          const result = await sendOnPress(
            write,
            DESTROY_METHOD,
            "Couldn't destroy the sandbox.",
            () => {
              const viewer = signedInUserId();
              if (viewer !== null) {
                recordEndedSandboxHost(target.hostId, {
                  name: target.displayName,
                  at: Date.now(),
                  actor: { userId: viewer, displayName: null },
                });
              }
              return binding.auth.destroySandbox(
                sandboxId,
                destroyGuardFor(request),
                true,
              );
            },
          );
          // Ordinary Destroy is idempotent on a 404. A guarded batch cannot tell
          // an already destroyed row from lost authority, so it records a skip.
          if (result.kind === "ok") {
            // The server's own row, from the answer to this press, never a
            // guess. It belongs to the account that pressed.
            if (result.sandbox !== undefined) {
              const stillThisAccount = (): boolean =>
                signedInUserId() === startedFor;
              // The list write awaits a cancel, so the records the Hosts page
              // falls back to are written first, in this turn.
              recordAnsweredDestroyState(
                queryClient,
                binding.directory,
                result.sandbox,
                stillThisAccount,
              );
              await recordSandboxRowAnswer(
                queryClient,
                sandboxQueryKeys.list(binding.auth, startedFor),
                result.sandbox,
                stillThisAccount,
              );
            }
            return result.settled;
          }
          if (
            result.kind === "refused" &&
            result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND &&
            request === undefined
          ) {
            return true;
          }
          forgetEndedSandboxHost(target.hostId);
          if (request !== undefined && isAuthorityFailure(result)) {
            throw new SandboxDestroySkippedError("authority");
          }
          if (
            request !== undefined &&
            result.kind === "refused" &&
            result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT
          ) {
            throw new SandboxDestroySkippedError("idle");
          }
          throw new SandboxOperationError(result);
        },
      ),
    onSuccess: (_data, _variables, context) => {
      if (feedback === "batch" || !settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      });
    },
    onError: (error, _variables, context) => {
      if (feedback === "batch" || !settledForStartingAccount(context)) return;
      if (error instanceof SandboxDestroySkippedError) {
        void queryClient.invalidateQueries({
          queryKey: authQueryKeys.registeredHostsAll(),
        });
        return;
      }
      toastFromAuthError(error, "Couldn't destroy the sandbox.");
    },
  };
}

/** Recheck each batch target through the current account's authorized list. */
async function readIdleDestroyTarget(input: {
  readonly auth: Pick<AuthService, "listSandboxes">;
  readonly sandboxId: string;
  readonly startedBy: string | null;
  readonly guard: SandboxDestroyBatchGuard;
  readonly snapshot: ReadonlyMap<string, SandboxSummary> | undefined;
}): Promise<SandboxSummary> {
  const { auth, sandboxId, startedBy, guard, snapshot } = input;
  if (signedInUserId() !== startedBy)
    throw new SandboxDestroySkippedError("authority");
  let row: SandboxSummary | undefined;
  if (snapshot !== undefined) {
    row = snapshot.get(sandboxId);
  } else {
    const listed = await auth.listSandboxes();
    // A sign-in can change while the authenticated read is in flight.
    if (signedInUserId() !== startedBy)
      throw new SandboxDestroySkippedError("authority");
    if (listed.kind !== "ok") {
      if (isAuthorityFailure(listed))
        throw new SandboxDestroySkippedError("authority");
      throw new SandboxOperationError(listed);
    }
    row = listed.response.sandboxes.find(
      (candidate) => candidate.id === sandboxId,
    );
  }
  if (row === undefined || row.kind === "automation")
    throw new SandboxDestroySkippedError("authority");
  const stateAllowed =
    guard === "offline"
      ? row.state === "stopped" || row.state === "failed"
      : row.state === "suspended" ||
        row.state === "stopped" ||
        row.state === "failed";
  if (row.frozen || !stateAllowed) {
    throw new SandboxDestroySkippedError("idle");
  }
  return row;
}

export function isSandboxAuthorityFailure(
  failure: SandboxControlFailure,
): boolean {
  return isAuthorityFailure(failure);
}

function isAuthorityFailure(failure: SandboxControlFailure): boolean {
  return (
    failure.kind === "unauthorized" ||
    (failure.kind === "refused" &&
      (failure.status === 403 || failure.status === 404))
  );
}
