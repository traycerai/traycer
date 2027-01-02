import {
  invalidateListAfterMutation,
  withListTrigger,
  listActivity,
} from "@/lib/list-reads";
import { refreshSandboxCostQueries } from "@/hooks/sandboxes/refresh-sandbox-cost-queries";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  SANDBOX_ANSWER_ONCE_RECORDED_KEY,
  SANDBOX_REFUSAL_CODE_BUSY,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxLifecycleVerb,
  type SandboxLifecycleVerbRequest,
  type SandboxSummary,
  type SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  sandboxCapacityWait,
  type SandboxLifecycleVerbFetchResult,
  type SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  requestSandboxWake,
  sandboxWakeRequestPending,
} from "@/lib/sandboxes/sandbox-wake-request";
import { followPressedWake } from "@/lib/sandboxes/sandbox-wake";
import { suspendAskedSessions } from "@/lib/sandboxes/suspend-asked-sessions";
import {
  useHostBinding,
  type HostDirectoryService,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  listedSandboxState,
  recordSandboxRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useAccountFencedMutation } from "@/hooks/sandboxes/use-account-fenced-mutation";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import {
  settledForStartingAccount,
  signedInUserId,
} from "@/lib/sandboxes/sandbox-account-fence";

/**
 * How a verb ended: `settled` (`200`, at rest, with the state the row reached,
 * which need not be the verb's own: a suspend can land `stopped`), `moving`
 * (`202`, still moving at the server's deadline), observed (the list owns
 * the outcome of a joined, cancelled or superseded wake), or `gone`
 * (`404 sandbox_not_found`: the row was destroyed while the verb waited,
 * typically by the card's own Destroy - nothing to report, the destroy
 * already said it).
 */
export type SandboxVerbOutcome =
  | { readonly kind: "settled"; readonly state: HostSandboxState | null }
  | { readonly kind: "moving" }
  | { readonly kind: "observed" }
  | { readonly kind: "gone" };

/** A press asks the server to answer once it has recorded the transition. */
const PRESS_REQUEST: SandboxLifecycleVerbRequest = {
  gesture: null,
  [SANDBOX_ANSWER_ONCE_RECORDED_KEY]: true,
};

const CONFIRMED_PRESS_REQUEST: SandboxLifecycleVerbRequest = {
  ...PRESS_REQUEST,
  force: true,
};

/**
 * A Suspend whose question named every open session. It is sent as a plain
 * one, and confirmed only if the server refuses it for those sessions alone.
 */
interface AskedSuspend {
  readonly askedSessions: readonly string[];
}

// Retry always uses the plain lifecycle verb, never the confirmation.
type SandboxVerbPress = SandboxLifecycleVerb | "force-suspend" | AskedSuspend;

interface SandboxVerbContext {
  readonly directory: HostDirectoryService | null;
  /** The account signed in when the verb started. */
  readonly userId: string | null;
  /** The state it was listed in when the verb was pressed; `null` if unlisted. */
  readonly pressedFrom: HostSandboxState | null;
  /** Server transition time on the stopped Mac the person pressed. */
  readonly macStopAt: number | null;
}

export type SandboxVerbMutation = UseMutationResult<
  SandboxVerbOutcome,
  Error,
  SandboxVerbPress,
  SandboxVerbContext
>;

/**
 * `POST /api/sandboxes/:id/{suspend,resume,stop,start}` for one sandbox, the
 * card's lifecycle actions. Bound to the sandbox at hook level, so a
 * re-render cannot re-point a verb already in flight. `useSandboxOperation`
 * observes every caller's mutation for this sandbox, including confirmations.
 *
 * Resolves to a {@link SandboxVerbOutcome}. `202` (still moving at the
 * server's deadline) and a `404` for a row destroyed meanwhile are success
 * too: the list's next read shows where it landed. Success refreshes the
 * host list, the sandbox list, the fleet and the cost view (the burn moved),
 * as a destroy does. A caller's per-call callbacks run only for the account
 * that started the verb, as the hook's own do.
 */
export function useSandboxVerb(
  target: string | SandboxSummary,
): SandboxVerbMutation {
  const sandboxId = typeof target === "string" ? target : target.id;
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const press = useWritePress();
  const mutation = usePressCapturedMutation<
    SandboxVerbOutcome,
    Error,
    SandboxVerbPress,
    WritePress,
    SandboxVerbContext
  >(press, {
    mutationKey: sandboxMutationKeys.verb(sandboxId),
    onMutate: (action): SandboxVerbContext => {
      const userId = signedInUserId();
      return {
        directory: binding === null ? null : binding.directory,
        userId,
        macStopAt:
          action === "start" &&
          typeof target !== "string" &&
          target.os === "macos" &&
          target.state === "stopped"
            ? target.lastTransitionAt
            : null,
        pressedFrom: listedSandboxState(
          queryClient,
          binding,
          sandboxId,
          userId,
        ),
      };
    },
    mutationFn: (action, write) =>
      onWritePress(
        write,
        "sandboxes.verb",
        null,
        async (): Promise<SandboxVerbOutcome> => {
          if (binding === null) {
            throw new Error("Sign in to change this sandbox.");
          }
          const { auth } = binding;
          const startedFor = signedInUserId();
          const force = action === "force-suspend";
          const confirmed = force || typeof action === "object";
          const verb = confirmed ? "suspend" : action;
          if (
            force &&
            !mayConfirmSuspend(queryClient, auth, target, startedFor)
          )
            throw new Error(
              "This sandbox changed. Check its status and try again.",
            );
          const send = (request: SandboxLifecycleVerbRequest) =>
            auth.runSandboxVerb(
              sandboxId,
              verb,
              request,
              SANDBOX_VERB_FETCH_TIMEOUT_MS,
            );
          let result =
            verb === "start" || verb === "resume"
              ? await directWake(queryClient, auth, target, verb)
              : await send(force ? CONFIRMED_PRESS_REQUEST : PRESS_REQUEST);
          if (await yesAnswers(result, action, target, binding))
            result = await sendOnPress(write, "sandboxes.verb", null, () =>
              send(CONFIRMED_PRESS_REQUEST),
            );
          if (result === null) return { kind: "observed" };
          if (result.kind === "ok") {
            // The server's own row, from the answer to this press, never a
            // guess. It belongs to the account that pressed.
            if (result.sandbox !== undefined) {
              await recordSandboxRowAnswer(
                queryClient,
                sandboxQueryKeys.list(auth, startedFor),
                result.sandbox,
                () => signedInUserId() === startedFor,
              );
              if (signedInUserId() === startedFor)
                followPressedWake({
                  client: queryClient,
                  binding,
                  row: result.sandbox,
                });
            }
            return verbOutcome(result, confirmed);
          }
          if (
            result.kind === "refused" &&
            result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
          ) {
            return { kind: "gone" };
          }
          throw new SandboxOperationError(result);
        },
      ),
    onSettled: (_data, _error, _verb, context) => {
      // Settled, not success: a `sandbox_busy` refusal puts the row back to
      // `awake` and a conflict means it moved, so the lists are stale either
      // way.
      if (!settledForStartingAccount(context)) return;
      void context.directory?.refresh();
      requestFleetRefresh(runnerHost);
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      refreshSandboxCostQueries(queryClient, sandboxQueryKeys.costsAll());
    },
  });
  return useAccountFencedMutation(mutation);
}

/**
 * Whether the yes already given answers this refusal: the sessions the
 * question named are all that keeps the sandbox in use, as its host says now.
 * The list the question showed can be a poll old.
 */
async function yesAnswers(
  result: SandboxLifecycleVerbFetchResult | null,
  action: SandboxVerbPress,
  target: string | SandboxSummary,
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient">,
): Promise<boolean> {
  if (
    typeof action !== "object" ||
    typeof target === "string" ||
    result?.kind !== "refused" ||
    result.code !== SANDBOX_REFUSAL_CODE_BUSY ||
    result.forceSuspendSupported !== true
  )
    return false;
  const status = await resolveNamedHostClient(binding, target.hostId)
    ?.request("host.status", {})
    .catch(() => null);
  // In use with no agent or terminal at work: something the list leaves out.
  if (!status?.busySessionCount) return false;
  const open = suspendAskedSessions(
    status.sessions,
    status.busyBreakdown?.shells ?? null,
  );
  return open !== null && open.every((id) => action.askedSessions.includes(id));
}

function verbOutcome(
  result: Extract<SandboxLifecycleVerbFetchResult, { kind: "ok" }>,
  confirmed: boolean,
): SandboxVerbOutcome {
  if (!result.settled) return { kind: "moving" };
  if (confirmed && result.state !== "suspended" && result.state !== "stopped")
    return { kind: "observed" };
  return { kind: "settled", state: result.state };
}

/** A changed row must get a new confirmation, even before React renders it. */
function mayConfirmSuspend(
  client: QueryClient,
  auth: AuthService,
  target: string | SandboxSummary,
  userId: string | null,
): boolean {
  if (typeof target === "string" || userId === null) return false;
  const list = client.getQueryState<SandboxListResponse | null>(
    sandboxQueryKeys.list(auth, userId),
  );
  const row = list?.data?.sandboxes.find((item) => item.id === target.id);
  return (
    list?.status === "success" &&
    row?.state === "awake" &&
    row.hostId === target.hostId &&
    row.environmentId === target.environmentId &&
    row.lastTransitionAt === target.lastTransitionAt &&
    !row.frozen &&
    !row.updating
  );
}

function atRest(state: HostSandboxState | null): boolean {
  return state === "stopped" || state === "suspended" || state === "released";
}

/** Keep the list live while the lifecycle POST is held, even before a 202. */
async function directWake(
  client: QueryClient,
  auth: AuthService,
  target: string | SandboxSummary,
  verb: SandboxWakeVerb,
): Promise<SandboxLifecycleVerbFetchResult | null> {
  const id = typeof target === "string" ? target : target.id;
  const queryKey = sandboxQueryKeys.list(auth, signedInUserId());
  const listed = (): SandboxSummary | undefined =>
    client
      .getQueryData<SandboxListResponse | null>(queryKey)
      ?.sandboxes.find((item) => item.id === id);
  const initial = listed() ?? (typeof target === "string" ? undefined : target);
  if (initial?.state === "starting" || initial?.state === "resuming")
    return null;
  if (initial?.capacityWaitSupported !== true || !auth.supportsCapacityWait())
    return auth.runSandboxVerb(
      id,
      verb,
      PRESS_REQUEST,
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    );
  // Another wake's request for this row can still be unanswered before the
  // list reflects its transition.
  const besidePendingWake =
    sandboxWakeRequestPending(auth, id, false) ||
    sandboxWakeRequestPending(auth, id, true);
  const request = requestSandboxWake({
    auth,
    row: initial,
    verb,
    gesture: null,
    timeoutMs: SANDBOX_VERB_FETCH_TIMEOUT_MS,
    waitForCapacity: true,
    answerOnceRecorded: true,
  });
  const chosen = auth.chosenSignIn();
  const current = (): boolean => auth.signInCurrent(chosen);
  const ended = Promise.withResolvers<null>();
  const account = useAuthStore.subscribe(() => {
    if (!current()) ended.resolve(null);
  });
  // A rest carrying a new wake id or a replacement releases the button
  // even if the original request is still waiting for a response.
  let observedId: string | undefined;
  const { queryHash } = client.defaultQueryOptions({ queryKey });
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (
      event.query.queryHash !== queryHash ||
      event.type !== "updated" ||
      event.action.type !== "success"
    )
      return;
    const row = listed();
    const operationId = row?.wakeOperationId;
    if (
      row === undefined ||
      row.lastTransitionAt < initial.lastTransitionAt ||
      operationId === undefined ||
      operationId === initial.wakeOperationId
    )
      return;
    if (
      (observedId !== undefined && observedId !== operationId) ||
      atRest(row.state)
    )
      ended.resolve(null);
    observedId = operationId;
  });
  const poll = setInterval(() => {
    if (!current()) {
      ended.resolve(null);
      return;
    }
    if (client.getQueryState(queryKey)?.fetchStatus === "fetching")
      listActivity.count("capacity-wake:timer", "join", 1);
    void withListTrigger(client, "capacity-wake:timer", () =>
      client.refetchQueries(
        { queryKey, exact: true, type: "active" },
        { cancelRefetch: false },
      ),
    );
  }, 2_000);
  try {
    const result = await Promise.race([request, ended.promise]);
    if (!current() || result === null) return null;
    return directWakeAnswer(result, listed(), observedId, besidePendingWake);
  } finally {
    clearInterval(poll);
    unsubscribe();
    account();
  }
}

// A settled POST can report rollback before the first list tick. Only
// the list distinguishes cancellation from a failed launch.
function directWakeAnswer(
  result: SandboxLifecycleVerbFetchResult,
  row: SandboxSummary | undefined,
  observedId: string | undefined,
  besidePendingWake: boolean,
): SandboxLifecycleVerbFetchResult | null {
  // Another wake's queue cannot hide a refusal of this press. A transition
  // conflict is that queue answering, or an unanswered wake request this press
  // was sent beside, so the list keeps it.
  if (
    result.kind === "refused" &&
    result.code !== SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT
  )
    return result;
  if (row !== undefined && sandboxCapacityWait(row) !== null) return null;
  if (besidePendingWake && result.kind === "refused") return null;
  if (result.kind !== "ok") return result;
  if (result.settled && atRest(result.state)) return null;
  if (observedId !== undefined && result.wakeOperationId !== observedId)
    return null;
  return result;
}
