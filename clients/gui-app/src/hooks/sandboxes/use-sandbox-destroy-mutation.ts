import { invalidateListAfterMutation } from "@/lib/list-reads";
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
  SandboxListFetchResult,
  SandboxVerbFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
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
import { sandboxStateAwake } from "@/lib/sandboxes/sandbox-row-lines";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";
import {
  forgetEndedSandboxHost,
  recordEndedSandboxHost,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  recordConfirmedSandboxEnd,
  recordListedEnd,
  rememberSandboxIds,
} from "@/stores/sandboxes/listed-sandbox-states-store";

// A 202 can still be in flight. A returned row must describe the end
// of this host. The idempotent 404 path never reaches this check.
function recordDestroyConfirmation(
  result: Extract<SandboxVerbFetchResult, { kind: "ok" }>,
  target: Pick<SandboxSummary, "hostId" | "displayName">,
  startedFor: string | null,
): void {
  if (startedFor === null || signedInUserId() !== startedFor) return;
  const row = result.sandbox;
  if (row !== undefined) {
    if (row.hostId === target.hostId) {
      if (row.state === "destroying") rememberSandboxIds([row]);
      recordListedEnd(row);
    }
  } else if (result.settled) {
    recordConfirmedSandboxEnd(target.hostId, {
      name: target.displayName,
      at: Date.now(),
      actor: { userId: startedFor, displayName: null },
    });
  }
}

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
 * What a batch target must still be to be destroyed, by what the person was
 * shown of it. `"idle"`: `suspended`, `stopped` or `failed`. `"offline"`:
 * `stopped` or `failed`, never `suspended`. `"out-of-credits"`: still out of
 * credits. `"none"`: anything, for a target shown awake. `"not-awake"` and
 * `"out-of-credits-asleep"`: also not awake, for one that was not shown so.
 */
export type SandboxDestroyBatchGuard =
  | "idle"
  | "offline"
  | "out-of-credits"
  | "out-of-credits-asleep"
  | "none"
  | "not-awake";

/**
 * The guard the server checks again. It refuses a sandbox that is out of
 * credits under either of its own, so that one is checked on the list alone.
 */
const SERVER_GUARD: Record<SandboxDestroyBatchGuard, SandboxDestroyGuard> = {
  idle: true,
  offline: "offline",
  "out-of-credits": false,
  "out-of-credits-asleep": false,
  none: false,
  "not-awake": false,
};

/** A batch retry retains its guard and confirming account. */
export type SandboxDestroyRequest = void | {
  readonly startedBy: string | null;
  readonly guard: SandboxDestroyBatchGuard;
  /** The list a batch's requests share; without it the request reads its own. */
  readonly readList?: () => Promise<SandboxListFetchResult>;
};

const SKIPPED_BECAUSE = {
  idle: "no longer idle",
  awake: "now awake",
  "out-of-credits": "now out of credits",
  "credits-back": "no longer out of credits",
  authority: "no longer available to destroy",
};

type SkippedReason = keyof typeof SKIPPED_BECAUSE;

export class SandboxDestroySkippedError extends Error {
  constructor(reason: SkippedReason) {
    super(`${SKIPPED_BECAUSE[reason]}, left as it is`);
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
  return request === undefined ? false : SERVER_GUARD[request.guard];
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
              : await readBatchDestroyTarget({
                  readList:
                    request.readList ??
                    (() =>
                      binding.auth.listSandboxes("sandbox-destroy:mutation")),
                  sandboxId,
                  startedBy: request.startedBy,
                  guard: request.guard,
                });
          if (target === null) return true;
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
          // Ordinary Destroy is idempotent on a 404. A batch cannot tell
          // an already destroyed row from lost authority, so it records a skip.
          if (result.kind === "ok") {
            recordDestroyConfirmation(result, target, startedFor);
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
            destroyGuardFor(request) !== false &&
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
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
    },
    onError: (error, _variables, context) => {
      if (feedback === "batch" || !settledForStartingAccount(context)) return;
      if (error instanceof SandboxDestroySkippedError) {
        void invalidateListAfterMutation(queryClient, {
          queryKey: authQueryKeys.registeredHostsAll(),
        });
        return;
      }
      toastFromAuthError(error, "Couldn't destroy the sandbox.");
    },
  };
}

/**
 * Recheck each batch target through the current account's authorized list.
 * `null` once a good read no longer has it: it is gone already.
 */
async function readBatchDestroyTarget(input: {
  readonly readList: () => Promise<SandboxListFetchResult>;
  readonly sandboxId: string;
  readonly startedBy: string | null;
  readonly guard: SandboxDestroyBatchGuard;
}): Promise<SandboxSummary | null> {
  const { readList, sandboxId, startedBy, guard } = input;
  if (signedInUserId() !== startedBy)
    throw new SandboxDestroySkippedError("authority");
  const listed = await readList();
  // A sign-in can change while the authenticated read is in flight.
  if (signedInUserId() !== startedBy)
    throw new SandboxDestroySkippedError("authority");
  if (listed.kind !== "ok") {
    if (isAuthorityFailure(listed))
      throw new SandboxDestroySkippedError("authority");
    throw new SandboxOperationError(listed);
  }
  const row = listed.response.sandboxes.find(
    (candidate) => candidate.id === sandboxId,
  );
  if (row === undefined) return null;
  if (row.kind === "automation")
    throw new SandboxDestroySkippedError("authority");
  const movedOn = refusedByGuard(guard, row);
  if (movedOn !== null) throw new SandboxDestroySkippedError(movedOn);
  return row;
}

function refusedByGuard(
  guard: SandboxDestroyBatchGuard,
  row: SandboxSummary,
): SkippedReason | null {
  switch (guard) {
    case "none":
      return null;
    case "not-awake":
      return sandboxStateAwake(row.state) ? "awake" : null;
    case "out-of-credits":
      return row.frozen ? null : "credits-back";
    case "out-of-credits-asleep":
      if (!row.frozen) return "credits-back";
      return sandboxStateAwake(row.state) ? "awake" : null;
    case "idle":
    case "offline": {
      const rests =
        row.state === "stopped" ||
        row.state === "failed" ||
        (guard === "idle" && row.state === "suspended");
      if (!rests) return "idle";
      return row.frozen ? "out-of-credits" : null;
    }
  }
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
