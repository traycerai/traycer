import { useEffect } from "react";
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { rememberedStart } from "@/stores/task-move/task-move-window";
import type {
  TaskMoveCall,
  TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import type {
  TaskMove,
  TaskMovePlan,
  TaskMovePreviewResponse,
  TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { blockingLayerClaimed } from "@/components/layout/shell/blocking-layer-claim";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInLifetimeKey } from "@/lib/auth/sign-in-lifetime";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { appServerClock } from "@/lib/clock/app-server-clock";
import { taskMoveRefusalSentence } from "@/lib/task-move/task-move-overview";
import { taskMoveFreezes } from "@/lib/task-move/task-move-progress";
import { useHostBinding } from "@/lib/host";
import {
  taskMoveMutationKeys,
  taskMoveQueryKeys,
} from "@/lib/query-keys/task-move-query-keys";
import { overMenu } from "@/lib/toast/over-menu";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  type StartAttempt,
  taskMoveInstanceKey,
  moveDraftKey,
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";

/** How often an open move dialog reads the move again. */
const TASK_MOVE_POLL_MS = 2_000;

/** How often a window whose computer does not serve the task asks again. */
const TASK_MOVE_ASK_MS = 60_000;

// A new task can return an unnamed refusal until the server stores it.
const FIRST_MOVE_RETRY_MS = [500, 1_000, 2_000];
// All observers of the cached query share its first answer, even across remounts.
const answeredMoveQueries = new WeakSet<Query<TaskMoveRead>>();

const UNAVAILABLE = "The move could not be read";

/**
 * A read answers the move and whether starting one is allowed, or the
 * server's refusal.
 */
export type TaskMoveRead =
  | {
      readonly kind: "move";
      readonly move: TaskMove | null;
      readonly startsAllowed: boolean;
    }
  | { readonly kind: "refused"; readonly code: TaskMoveRefusalCode };

export type TaskMovePreviewRead =
  | { readonly kind: "preview"; readonly preview: TaskMovePreviewResponse }
  | { readonly kind: "refused"; readonly code: TaskMoveRefusalCode };

/** Sends one call; never throws for a refusal, throws for no usable answer. */
async function sendTaskMove(
  auth: AuthService | null,
  call: TaskMoveCall,
): Promise<Exclude<TaskMoveResult, { kind: "unavailable" }>> {
  if (auth === null) throw new Error(UNAVAILABLE);
  const result = await auth.taskMove(call);
  if (result.kind === "unavailable") throw new Error(UNAVAILABLE);
  return result;
}

interface TaskMoveSession {
  readonly auth: AuthService | null;
  readonly viewerId: string;
  readonly ready: boolean;
}

function useTaskMoveSession(): TaskMoveSession {
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return {
    auth,
    viewerId,
    ready: auth !== null && viewerId.length > 0 && authorized,
  };
}

type MovePoll =
  | boolean
  | "while-moving"
  | "each-minute"
  | "review"
  | { readonly invitations: string; readonly review?: true };

// The task controller and its visible surface share one read of each notice.
const invitationReads = new WeakMap<
  Query<TaskMoveRead>,
  { ids: string; errors: number; updates: number }
>();
// An earlier empty result or a different request says nothing about a new
// invitation. A successful read advances this count even for equal data.
function awaitingInvitation(query: Query<TaskMoveRead>) {
  return invitationReads.get(query)?.updates === query.state.dataUpdateCount;
}

function invitationInterval(query: Query<TaskMoveRead>) {
  const start = invitationReads.get(query)?.errors ?? 0;
  return (
    FIRST_MOVE_RETRY_MS[query.state.errorUpdateCount - start - 1] ??
    TASK_MOVE_ASK_MS
  );
}

function reviewInterval(read: TaskMoveRead | undefined): number | false {
  return read?.kind === "move" && read.move?.state === "requested"
    ? TASK_MOVE_POLL_MS
    : false;
}
function moveStaleTime(poll: MovePoll): number {
  if (poll === true || poll === "review") return 0;
  return poll === "each-minute" ? TASK_MOVE_ASK_MS : 30_000;
}

function idleInterval(poll: MovePoll, query: Query<TaskMoveRead>) {
  const { data, dataUpdateCount, status } = query.state;
  if (poll === "each-minute") return TASK_MOVE_ASK_MS;
  if (
    poll !== false &&
    data?.kind === "move" &&
    data.move?.state === "requested"
  )
    return TASK_MOVE_ASK_MS;
  // A failed refetch retains the old refusal without advancing the count.
  if (
    status === "success" &&
    data?.kind === "refused" &&
    data.code === "UNKNOWN" &&
    !answeredMoveQueries.has(query)
  )
    return FIRST_MOVE_RETRY_MS[dataUpdateCount - 1] ?? false;
  return false;
}

async function readTaskMove(
  client: QueryClient,
  session: TaskMoveSession,
  taskId: string,
): Promise<TaskMoveRead> {
  const result = await sendTaskMove(session.auth, {
    op: "get",
    body: { taskId },
  });
  // An unrecognized refusal cannot settle an invitation. Treat it like
  // an unavailable read so the last request stays visible and retries.
  if (result.kind === "refused" && result.code === "UNKNOWN") {
    const query = client.getQueryCache().find<TaskMoveRead>({
      queryKey: taskMoveQueryKeys.move(session.viewerId, taskId),
    });
    const held = query?.state.data;
    if (
      (query && awaitingInvitation(query)) ||
      (held?.kind === "move" && held.move?.state === "requested")
    )
      throw new Error(UNAVAILABLE);
  }
  if (result.kind === "move" || result.kind === "refused") return result;
  throw new Error(UNAVAILABLE);
}

const moves = useTaskMoveDialogStore.getState;

function attemptForRead(client: QueryClient, viewerId: string, taskId: string) {
  const store = moves();
  const attempt = store.attempts.get(taskId);
  if (attempt) return attempt;
  const marker = rememberedStart(viewerId, taskId);
  if (!marker || store.reviews.has(taskId) || store.results.has(taskId)) return;
  const cached = client.getQueryData<TaskMoveRead>(
    taskMoveQueryKeys.move(viewerId, taskId),
  );
  if (cached?.kind === "move" && accepted(cached.move, marker.moveId)) return;
  const restored: StartAttempt = {
    ...marker,
    taskId,
    previousMoveId: undefined,
    state: "checking",
    delay: TASK_MOVE_POLL_MS,
  };
  store.setAttempt(restored);
  return restored;
}

function backOff(attempt: StartAttempt) {
  moves().setAttempt({ ...attempt, delay: Math.min(attempt.delay * 2, 30000) });
}

function unresolvedStartNotice(attempt: StartAttempt, move: TaskMove | null) {
  const failed = () => toast.error(WRITE_FAILURE_LINES.start);
  if (!move) return failed;
  if (move.state === "requested")
    return move.moveId === attempt.moveId ? failed : null;
  if (
    move.moveId === attempt.moveId ||
    (move.state !== "done" && move.state !== "cancelled")
  )
    return null;
  // A different finished move can hide the outcome of this start.
  if (move.moveId === attempt.previousMoveId) return failed;
  return () => toast("We couldn't confirm this move. Check the task.");
}

function settleRead(
  viewerId: string,
  attempt: StartAttempt,
  read: TaskMoveRead,
  readAt: number,
) {
  const { taskId, moveId } = attempt;
  if (attempt.state === "starting") return;
  if (read.kind === "refused" && read.code === "UNKNOWN")
    return backOff(attempt);
  const notice =
    read.kind === "move" ? unresolvedStartNotice(attempt, read.move) : null;
  // Start can still be evaluating before it writes its first row. Even a
  // response received after the deadline may have been read before it.
  if (notice && readAt <= attempt.pressedAt + TASK_MOVE_TIMEOUT_MS)
    return backOff(attempt);
  moves().settleStart(taskId, moveId);
  if (read.kind === "move" && accepted(read.move, moveId)) return;
  moves().forgetMove(viewerId, taskId, moveId);
  if (notice) overMenu(notice);
}

function retireMissingProgress(
  viewerId: string,
  taskId: string,
  read: TaskMoveRead,
) {
  const store = moves();
  if (store.results.has(taskId)) return;
  const moveId =
    store.reviews.get(taskId)?.moveId ??
    rememberedStart(viewerId, taskId)?.moveId;
  if (moveId && (read.kind === "refused" || !accepted(read.move, moveId)))
    store.forgetMove(viewerId, taskId, moveId);
}

// Keep the history only as long as the shared query. A delayed terminal
// snapshot must not replace its successor and turn off progress polling.
const replacedMoves = new WeakMap<object, Set<string>>();
function currentRead(
  client: QueryClient,
  viewerId: string,
  taskId: string,
  read: TaskMoveRead,
) {
  const query = client
    .getQueryCache()
    .find<TaskMoveRead>({ queryKey: taskMoveQueryKeys.move(viewerId, taskId) });
  const held = query?.state.data;
  if (!query || read.kind !== "move" || !read.move) return read;
  const retired = replacedMoves.get(query) ?? new Set<string>();
  if (retired.has(read.move.moveId)) return held ?? { ...read, move: null };
  if (
    held?.kind === "move" &&
    held.move &&
    held.move.moveId !== read.move.moveId &&
    (held.move.state === "done" || held.move.state === "cancelled")
  ) {
    retired.add(held.move.moveId);
    replacedMoves.set(query, retired);
  }
  return read;
}

async function readAndSettleStart(
  client: QueryClient,
  session: TaskMoveSession,
  taskId: string | null,
  signal: AbortSignal,
) {
  if (!taskId) throw new Error(UNAVAILABLE);
  const { viewerId } = session;
  const attempt = attemptForRead(client, viewerId, taskId);
  const readAt = Date.now();
  let answer: TaskMoveRead;
  try {
    answer = await readTaskMove(client, session, taskId);
  } catch (error) {
    if (
      !signal.aborted &&
      attempt?.state === "checking" &&
      moves().attempts.get(taskId) === attempt
    )
      backOff(attempt);
    throw error;
  }
  if (signal.aborted) return answer;
  const read = currentRead(client, viewerId, taskId, answer);
  if (read === answer && moves().attempts.get(taskId) === attempt) {
    if (attempt) settleRead(viewerId, attempt, read, readAt);
    else retireMissingProgress(viewerId, taskId, read);
  }
  return read;
}

/**
 * The task's newest move. `poll` reads it every 2 seconds, for a surface that
 * shows the move while it is on screen. `"while-moving"` polls frozen moves
 * every two seconds and open requests once a minute. `"each-minute"` does
 * that too, and otherwise asks once a minute at most. Hidden windows do not poll.
 */
export function useTaskMoveQuery(
  taskId: string | null,
  poll: MovePoll,
): UseQueryResult<TaskMoveRead> {
  const session = useTaskMoveSession();
  const client = useQueryClient();
  const invitations = typeof poll === "object" ? poll.invitations : "";
  const reviewing =
    poll === "review" || (typeof poll === "object" && poll.review);
  // A native notification can open the dialog before the task sees the
  // invitation. Check before subscribing, since the dialog also reads on mount.
  const joiningRead =
    reviewing &&
    client.getQueryState(taskMoveQueryKeys.move(session.viewerId, taskId ?? ""))
      ?.fetchStatus === "fetching";
  const result = useQuery(
    // `auth` is the session of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<TaskMoveRead>({
      queryKey: taskMoveQueryKeys.move(session.viewerId, taskId ?? ""),
      meta: signInReadMeta(session.viewerId, null),
      enabled: session.ready && taskId !== null && taskId.length > 0,
      retry: false,
      staleTime: moveStaleTime(reviewing ? "review" : poll),
      refetchInterval: (query) => {
        const { data } = query.state;
        const answered = data?.kind === "move";
        if (answered) answeredMoveQueries.add(query);
        const attempt = taskId ? moves().attempts.get(taskId) : null;
        if (attempt?.state === "checking") return attempt.delay;
        if (invitations && query.state.status === "error")
          return invitationInterval(query);
        if (data?.kind === "refused" && data.code !== "UNKNOWN") return false;
        if (reviewing) return reviewInterval(data);
        if (
          poll === true ||
          (poll !== false && answered && taskMoveFreezes(data.move))
        )
          return TASK_MOVE_POLL_MS;
        return idleInterval(poll, query);
      },
      refetchIntervalInBackground: false,
      queryFn: ({ client, signal }) =>
        readAndSettleStart(client, session, taskId, signal),
    }),
  );
  const { viewerId, ready } = session;
  useEffect(() => {
    if (!invitations || !ready || !taskId) return;
    const queryKey = taskMoveQueryKeys.move(viewerId, taskId);
    const query = client
      .getQueryCache()
      .find<TaskMoveRead>({ queryKey, exact: true });
    if (!query) return;
    const previous = invitationReads.get(query)?.ids;
    if (
      previous === invitations ||
      (reviewing && previous?.split(",").includes(invitations))
    )
      return;
    invitationReads.set(query, {
      ids: invitations,
      errors: query.state.errorUpdateCount,
      updates: query.state.dataUpdateCount,
    });
    if (reviewing && !joiningRead) return;
    // Refetch alone can join a get that began before this invitation.
    void client.cancelQueries({ queryKey, exact: true });
    void client.invalidateQueries({ queryKey, exact: true });
  }, [client, viewerId, ready, taskId, invitations, reviewing, joiningRead]);
  return result;
}

export function useInvitationRead(taskId: string, moveId: string) {
  const read = useTaskMoveQuery(taskId, { invitations: moveId, review: true });
  const matching =
    read.data?.kind === "move" && read.data.move?.moveId === moveId;
  // A known request stays usable during a failed refresh. All other cached
  // answers must be verified after opening this invitation.
  const fresh = read.isFetchedAfterMount && read.isSuccess;
  return {
    data: matching || fresh ? read.data : undefined,
    isError: read.isError,
  };
}

export function ownReview(move: TaskMove | null, viewerId: string): boolean {
  return (
    move?.state === "requested" &&
    move.to.kind === "personal" &&
    move.to.userId === viewerId &&
    move.requestedByUserId === viewerId
  );
}

/**
 * Whether the task offers a move now: the server allows starting one and no
 * move of the task is under way. `null` while that is not known yet,
 * so an entry point can stand disabled rather than appear late; a `null`
 * task id asks nothing and answers no.
 */
export function useTaskMoveAvailable(taskId: string | null): boolean | null {
  const query = useTaskMoveQuery(taskId, false);
  const viewerId = useCloudChatViewerId();
  if (taskId === null || query.isError) return false;
  const read = query.data;
  if (read === undefined) return null;
  if (read.kind !== "move" || !read.startsAllowed) return false;
  if (ownReview(read.move, viewerId)) return true;
  const state = read.move?.state ?? null;
  return state === null || state === "done" || state === "cancelled";
}

/** The server's checks for `plan`, read again whenever the plan changes. */
export function useTaskMovePreviewQuery(
  taskId: string,
  plan: TaskMovePlan | null,
): UseQueryResult<TaskMovePreviewRead> {
  const session = useTaskMoveSession();
  return useQuery(
    // `auth` is the session of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<TaskMovePreviewRead>({
      queryKey: taskMoveQueryKeys.preview(session.viewerId, taskId, plan),
      meta: signInReadMeta(session.viewerId, null),
      enabled: session.ready && plan !== null,
      retry: false,
      staleTime: 0,
      placeholderData: keepPreviousData,
      queryFn: async ({ signal }) => {
        if (plan === null) throw new Error(UNAVAILABLE);
        const result = await sendTaskMove(session.auth, {
          op: "preview",
          body: { taskId, plan },
        });
        // Undo can return to this same plan before its abandoned read finishes.
        signal.throwIfAborted();
        if (result.kind === "preview" || result.kind === "refused") {
          return result;
        }
        throw new Error(UNAVAILABLE);
      },
    }),
  );
}

/** Every call that changes a move: start, cancel, request, decline. */
export type TaskMoveWriteCall =
  | Exclude<TaskMoveCall, { readonly op: "get" | "preview" | "decline" }>
  | (Extract<TaskMoveCall, { op: "decline" }> & {
      readonly selfRequest: boolean;
    });

function useTaskMoveMutationActive(op: TaskMoveWriteCall["op"]): boolean {
  const signIn = useSignInLifetime();
  return (
    useIsMutatingOf({
      mutationKey: [...taskMoveMutationKeys.send(), signIn],
      predicate: (mutation) => {
        const call = mutation.state.variables;
        return (
          typeof call === "object" &&
          call !== null &&
          "op" in call &&
          call.op === op
        );
      },
    }) > 0
  );
}

/**
 * Whether a start is on its way to Traycer cloud: the overview cannot be
 * closed then, since the move may already exist when the answer lands.
 */
export function useTaskMoveStarting(): boolean {
  return useTaskMoveMutationActive("start");
}

/**
 * While a decline is pending, lock the review's close controls so the
 * person can see a refusal if that review is still open.
 */
export function useTaskMoveDeclining(): boolean {
  return useTaskMoveMutationActive("decline");
}

/** What a call that failed outright says, by its op. */
const WRITE_FAILURE_LINES: Readonly<Record<TaskMoveWriteCall["op"], string>> = {
  start: "Couldn't start the move. Try again.",
  cancel: "Couldn't cancel. Try again.",
  request: "Couldn't send the request. Try again.",
  decline: "Couldn't decline. Try again.",
};

interface MoveWriter extends TaskMoveSession {
  readonly signIn: string | null;
  readonly current: () => boolean;
}

export function useMoveWriter(): MoveWriter {
  const session = useTaskMoveSession();
  const { auth, viewerId } = session;
  const signIn = useSignInLifetime();
  const current = () =>
    auth !== null &&
    signIn !== null &&
    auth.chosenSignIn().userId === viewerId &&
    signInLifetimeKey(auth) === signIn &&
    authorizesCloudCapability(useAuthStore.getState().status);
  return { ...session, signIn, current };
}

/**
 * Sends a call that changes a move and reads the move again. The answer is
 * the move as the server holds it, or its refusal; an unusable answer is the
 * mutation's error. `start` is safe to repeat: the app mints the move id.
 * `onAnswer` runs even after the surface closes, unless a newer move read
 * has already superseded the answer.
 */
export function useTaskMoveSendMutation(
  onAnswer: ((answer: TaskMoveRead, call: TaskMoveWriteCall) => void) | null,
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const session = useMoveWriter();
  return useTaskMoveWrite(
    session,
    [...taskMoveMutationKeys.send(), session.signIn],
    onAnswer,
    null,
  );
}

interface RequestContext {
  readonly draftKey: string;
  readonly current: () => boolean;
}

// An expired request can still read as requested until cleanup runs.
export function isOpenMoveRequest(move: TaskMove): boolean {
  const now = Date.now() + (appServerClock.currentState().offsetMs ?? 0);
  return (
    move.state === "requested" &&
    (move.expiresAt === null || move.expiresAt > now)
  );
}

async function sendRequest(
  auth: AuthService | null,
  call: Extract<TaskMoveCall, { op: "request" }>,
  context: RequestContext,
): Promise<TaskMoveRead> {
  let body = call.body;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!context.current()) throw new Error(UNAVAILABLE);
    const answer = await sendTaskMove(auth, { op: "request", body });
    if (answer.kind === "refused") return answer;
    if (answer.kind !== "move" || answer.move === null || !context.current())
      throw new Error(UNAVAILABLE);
    if (isOpenMoveRequest(answer.move)) return answer;
    const { state } = answer.move;
    if (state !== "cancelled" && state !== "done" && state !== "requested")
      throw new Error(UNAVAILABLE);

    // Replaying a lost reply can return the old, ended row. Replace its id
    // once, within this mutation, and keep the new id if its reply is lost.
    if (attempt === 1) break;
    body = { ...body, moveId: crypto.randomUUID() };
    useTaskMoveDialogStore.getState().setRequestDraft(context.draftKey, {
      moveId: body.moveId,
      recipientUserId: body.recipientUserId,
    });
  }
  useTaskMoveDialogStore.getState().setRequestDraft(context.draftKey, null);
  return { kind: "refused", code: "MOVE_ENDED" };
}

function isReadForMove(read: TaskMoveRead, moveId: string): boolean {
  return read.kind === "move" && read.move?.moveId === moveId;
}

type WriteDisposition = "apply" | "follow" | "ignore" | "verify";

// A poll can already show a later step. Keep that snapshot, but still
// finish the action that belongs to this move (navigation or a decline).
function writeDisposition(
  call: TaskMoveWriteCall,
  answer: TaskMoveRead,
  held: TaskMove | null,
  previousId: unknown,
): WriteDisposition {
  if (!held || call.op === "request") return "apply";
  if (held.moveId !== call.body.moveId) {
    if (
      call.op === "start" &&
      (held.state === "done" || held.state === "cancelled")
    ) {
      if (held.moveId === previousId) return "apply";
      if (isReadForMove(answer, call.body.moveId)) return "verify";
    }
    return "ignore";
  }
  if (held.state === "requested") return "apply";
  if (call.op === "cancel" && held.state === "preparing") return "apply";
  if (
    call.op === "start" ||
    (call.op === "decline" && held.state === "cancelled")
  )
    return "follow";
  return "ignore";
}

function accepted(move: TaskMove | null, moveId: string) {
  return move?.moveId === moveId && move.state !== "requested";
}

function observedStart(taskId: string, moveId: string) {
  const state = useTaskMoveDialogStore.getState();
  return (
    state.moveEnds.has(taskMoveInstanceKey(taskId, moveId)) ||
    (state.started?.taskId === taskId && state.started.moveId === moveId)
  );
}

function useTaskMoveWrite(
  session: MoveWriter,
  mutationKey: readonly unknown[],
  onAnswer: ((answer: TaskMoveRead, call: TaskMoveWriteCall) => void) | null,
  request: RequestContext | null,
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const queryClient = useQueryClient();
  const { current } = session;
  function refresh(taskId: string) {
    if (!current()) return;
    return queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.move(session.viewerId, taskId),
    });
  }
  function cachedMove(taskId: string): TaskMove | null {
    const cached = queryClient.getQueryData<TaskMoveRead>(
      taskMoveQueryKeys.move(session.viewerId, taskId),
    );
    return cached?.kind === "move" ? cached.move : null;
  }
  async function verifyLostStart(taskId: string, moveId: string) {
    const attempt = moves().attempts.get(taskId);
    if (!attempt || attempt.moveId !== moveId) return;
    const queryKey = taskMoveQueryKeys.move(session.viewerId, taskId);
    await queryClient.cancelQueries({ queryKey, exact: true });
    if (!current() || moves().attempts.get(taskId) !== attempt) return;
    moves().setAttempt({ ...attempt, state: "checking" });
    // The query owns verification. The mutation must release Close immediately.
    void queryClient.invalidateQueries({ queryKey, exact: true });
  }
  function skipStartAnswer(
    { taskId, moveId }: { taskId: string; moveId: string },
    answer: TaskMoveRead,
    disposition: WriteDisposition,
  ) {
    const seen = observedStart(taskId, moveId);
    if (disposition !== "verify" || seen) moves().settleStart(taskId, moveId);
    const started = answer.kind === "move" && accepted(answer.move, moveId);
    // A poll already accepted this start. A late refusal cannot undo it.
    if (seen || disposition === "follow")
      return !started || disposition !== "follow";
    if (!started || disposition === "ignore")
      useTaskMoveDialogStore
        .getState()
        .forgetMove(session.viewerId, taskId, moveId);
    return false;
  }
  return useMutation<
    TaskMoveRead,
    Error,
    TaskMoveWriteCall,
    { previousId: string | undefined; attempt: StartAttempt | undefined }
  >({
    mutationKey,
    onMutate: async (call) => {
      const previousId = cachedMove(call.body.taskId)?.moveId;
      let attempt: StartAttempt | undefined;
      if (call.op === "start") {
        const { taskId, moveId } = call.body;
        attempt = {
          taskId,
          moveId,
          previousMoveId: previousId,
          pressedAt:
            rememberedStart(session.viewerId, taskId)?.pressedAt ?? Date.now(),
          state: "starting",
          delay: TASK_MOVE_POLL_MS,
        };
        moves().setAttempt(attempt);
        await queryClient.cancelQueries({
          queryKey: taskMoveQueryKeys.move(session.viewerId, call.body.taskId),
          exact: true,
        });
      }
      return { previousId, attempt };
    },
    onSettled: (_answer, _error, call, press) => {
      const { taskId, moveId } = call.body;
      if (
        press?.attempt &&
        !current() &&
        moves().attempts.get(taskId) === press.attempt
      )
        moves().settleStart(taskId, moveId);
    },
    mutationFn: async (call) => {
      if (!current()) throw new Error(UNAVAILABLE);
      if (call.op === "request" && request !== null)
        return sendRequest(session.auth, call, request);
      const result = await sendTaskMove(
        session.auth,
        call.op === "decline" ? { op: call.op, body: call.body } : call,
      );
      if (result.kind === "move" || result.kind === "refused") return result;
      throw new Error(UNAVAILABLE);
    },
    onSuccess: async (answer, call, press) => {
      if (!current()) return;
      const { taskId, moveId } = call.body;
      const disposition = writeDisposition(
        call,
        answer,
        cachedMove(taskId),
        press.previousId,
      );
      if (
        call.op === "start" &&
        skipStartAnswer(call.body, answer, disposition)
      )
        return;
      if (disposition === "ignore") return refresh(taskId);
      const queryKey = taskMoveQueryKeys.move(session.viewerId, taskId);
      if (disposition === "verify") {
        // A poll saw another finished move during Start. Check which came
        // last, but let a later poll win even if it returned identical data.
        await queryClient.cancelQueries({ queryKey, exact: true });
        if (!current()) return;
        const before = queryClient.getQueryState(queryKey)?.dataUpdateCount;
        const checked = await readTaskMove(queryClient, session, taskId).catch(
          () => null,
        );
        if (!current()) return;
        if (queryClient.getQueryState(queryKey)?.dataUpdateCount === before) {
          if (!checked) {
            return verifyLostStart(taskId, moveId);
          }
          queryClient.setQueryData(
            queryKey,
            currentRead(queryClient, session.viewerId, taskId, checked),
          );
        }
        moves().settleStart(taskId, moveId);
        if (accepted(cachedMove(taskId), moveId))
          overMenu(() => onAnswer?.(answer, call));
        else
          useTaskMoveDialogStore
            .getState()
            .forgetMove(session.viewerId, taskId, call.body.moveId);
        return;
      }
      if (answer.kind === "move" && disposition === "apply")
        queryClient.setQueryData(
          queryKey,
          currentRead(queryClient, session.viewerId, taskId, answer),
        );
      overMenu(() => onAnswer?.(answer, call));
      return refresh(taskId);
    },
    onError: async (_error, call) => {
      if (!current()) return;
      const { taskId, moveId } = call.body;
      if (call.op !== "start") {
        const message =
          call.op === "decline" && call.selfRequest
            ? "Couldn't cancel the move"
            : WRITE_FAILURE_LINES[call.op];
        overMenu(() => toast.error(message));
        return refresh(taskId);
      }
      if (
        observedStart(taskId, moveId) ||
        accepted(cachedMove(taskId), moveId)
      ) {
        moves().settleStart(taskId, moveId);
        return;
      }
      return verifyLostStart(taskId, moveId);
    },
  });
}

function moveDialogInTheWay(): boolean {
  const dialogs = useTaskMoveDialogStore.getState();
  return (
    dialogs.target !== null ||
    dialogs.acceptTarget !== null ||
    dialogs.requestTarget !== null ||
    dialogs.suspendedForConnectors !== null ||
    blockingLayerClaimed()
  );
}

/** Both Personal and the member picker request a move before reviewing it. */
export function useSendTaskMoveRequest(
  target: TaskMoveDialogTarget,
  taskTitle: string,
  members:
    | readonly { readonly userId: string; readonly label: string }[]
    | null,
) {
  const session = useMoveWriter();
  const { viewerId, signIn, current } = session;
  const queryClient = useQueryClient();
  const mutationKey = taskMoveMutationKeys.request(signIn, target.taskId);
  const sending = useIsMutatingOf({ mutationKey }) > 0;
  const key = moveDraftKey(target.taskId, target.environmentId);
  const send = useTaskMoveWrite(
    session,
    mutationKey,
    (answer, call) => {
      if (call.op !== "request") return;
      if (answer.kind === "refused") {
        if (useTaskMoveDialogStore.getState().requestTarget !== target)
          toast.error(taskMoveRefusalSentence(answer.code, target.teamName));
        return;
      }
      const held = answer.move;
      if (held === null) return;
      const dialogs = useTaskMoveDialogStore.getState();
      dialogs.setRequestDraft(key, null);
      if (dialogs.requestTarget === target) dialogs.closeRequest();
      const recipient =
        held.to.kind === "personal"
          ? held.to.userId
          : call.body.recipientUserId;
      if (recipient === viewerId) {
        const review = {
          taskId: target.taskId,
          moveId: held.moveId,
          taskTitle,
          ...(target.inBackground ? { inBackground: target.inBackground } : {}),
        };
        if (moveDialogInTheWay()) {
          toast(`“${taskTitle}” is ready to review.`, {
            action: {
              label: "Open request",
              onClick: () => {
                if (current()) dialogs.openAccept(review);
              },
            },
          });
        } else {
          dialogs.openAccept(review);
        }
        return;
      }
      const name =
        members?.find((member) => member.userId === recipient)?.label ?? "them";
      toast(`Asked ${name} to take over “${taskTitle}”.`);
    },
    { current, draftKey: key },
  );

  function request(recipientUserId: string): void {
    // A second press can beat the pending render or come from a reopened menu.
    if (!current() || queryClient.isMutating({ mutationKey }) > 0) return;
    const dialogs = useTaskMoveDialogStore.getState();
    const cached = queryClient.getQueryData<TaskMoveRead>(
      taskMoveQueryKeys.move(viewerId, target.taskId),
    );
    const move = cached?.kind === "move" ? cached.move : null;
    if (
      recipientUserId === viewerId &&
      move &&
      ownReview(move, viewerId) &&
      isOpenMoveRequest(move)
    ) {
      if (dialogs.requestTarget === target) dialogs.closeRequest();
      dialogs.openAccept({
        taskId: target.taskId,
        moveId: move.moveId,
        taskTitle,
        ...(target.inBackground ? { inBackground: target.inBackground } : {}),
      });
      return;
    }
    const previous = dialogs.requestDrafts.get(key);
    const moveId =
      previous?.recipientUserId === recipientUserId
        ? previous.moveId
        : crypto.randomUUID();
    dialogs.setRequestDraft(key, { moveId, recipientUserId });
    send.mutate({
      op: "request",
      body: { taskId: target.taskId, moveId, recipientUserId },
    });
  }
  return {
    viewerId,
    request,
    sending,
    data: send.data,
    submittedAt: send.submittedAt,
    reset: send.reset,
  };
}
