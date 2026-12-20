import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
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
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { taskMoveFreezes } from "@/lib/task-move/task-move-progress";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { useHostBinding } from "@/lib/host";
import {
  taskMoveMutationKeys,
  taskMoveQueryKeys,
} from "@/lib/query-keys/task-move-query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** How often an open move dialog reads the move again. */
const TASK_MOVE_POLL_MS = 2_000;

/** A route answer the app could not use: no answer, a signed-out session or an unreadable body. */
class TaskMoveUnavailableError extends Error {
  constructor() {
    super("The move could not be read");
    this.name = "TaskMoveUnavailableError";
  }
}

/** A read answers the move, or the server's refusal (`FEATURE_OFF` among them). */
export type TaskMoveRead =
  | { readonly kind: "move"; readonly move: TaskMove | null }
  | { readonly kind: "refused"; readonly code: TaskMoveRefusalCode };

export type TaskMovePreviewRead =
  | { readonly kind: "preview"; readonly preview: TaskMovePreviewResponse }
  | { readonly kind: "refused"; readonly code: TaskMoveRefusalCode };

/** Sends one call; never throws for a refusal, throws for no usable answer. */
async function sendTaskMove(
  auth: AuthService | null,
  call: TaskMoveCall,
): Promise<Exclude<TaskMoveResult, { kind: "unauthorized" | "unavailable" }>> {
  if (auth === null) throw new TaskMoveUnavailableError();
  const result = await auth.taskMove(call);
  if (result.kind === "unauthorized" || result.kind === "unavailable") {
    throw new TaskMoveUnavailableError();
  }
  return result;
}

function useTaskMoveSession(): {
  readonly auth: AuthService | null;
  readonly viewerId: string;
  readonly ready: boolean;
} {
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

/**
 * The task's newest move. `poll` reads it every 2 seconds, for a surface that
 * shows the move while it is on screen; `"while-moving"` only while the move
 * freezes the task. Nothing polls once the window is hidden.
 */
export function useTaskMoveQuery(
  taskId: string | null,
  poll: boolean | "while-moving",
): UseQueryResult<TaskMoveRead> {
  const session = useTaskMoveSession();
  // Once the server said moving is off, no idle task asks again this session;
  // a task whose move is still running is followed to its end.
  const featureOff = useTaskMoveDialogStore((state) => state.featureOff);
  return useQuery(
    // `auth` is the session of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<TaskMoveRead>({
      queryKey: taskMoveQueryKeys.move(session.viewerId, taskId ?? ""),
      meta: signInReadMeta(session.viewerId, null),
      enabled: (query) =>
        session.ready &&
        taskId !== null &&
        taskId.length > 0 &&
        (!featureOff ||
          (query.state.data?.kind === "move" &&
            query.state.data.move !== null &&
            taskMoveFreezes(query.state.data.move))),
      retry: false,
      staleTime: poll === true ? 0 : 30_000,
      refetchInterval: (query) =>
        poll === true ||
        (poll === "while-moving" &&
          query.state.data?.kind === "move" &&
          taskMoveFreezes(query.state.data.move))
          ? TASK_MOVE_POLL_MS
          : false,
      refetchIntervalInBackground: false,
      queryFn: async () => {
        if (taskId === null) throw new TaskMoveUnavailableError();
        const result = await sendTaskMove(session.auth, {
          op: "get",
          body: { taskId },
        });
        if (result.kind === "refused" && result.code === "FEATURE_OFF") {
          useTaskMoveDialogStore.getState().setFeatureOff();
        }
        if (result.kind === "move" || result.kind === "refused") return result;
        throw new TaskMoveUnavailableError();
      },
    }),
  );
}

/**
 * Whether the task offers a move now: the server answered (its switch is on)
 * and no move of the task is under way. `null` while that is not known yet,
 * so an entry point can stand disabled rather than appear late; a `null`
 * task id asks nothing and answers no.
 */
export function useTaskMoveAvailable(taskId: string | null): boolean | null {
  const query = useTaskMoveQuery(taskId, false);
  const featureOff = useTaskMoveDialogStore((state) => state.featureOff);
  if (taskId === null || featureOff || query.isError) return false;
  const read = query.data;
  if (read === undefined) return null;
  if (read.kind !== "move") return false;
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
      queryFn: async () => {
        if (plan === null) throw new TaskMoveUnavailableError();
        const result = await sendTaskMove(session.auth, {
          op: "preview",
          body: { taskId, plan },
        });
        if (result.kind === "preview" || result.kind === "refused") {
          return result;
        }
        throw new TaskMoveUnavailableError();
      },
    }),
  );
}

/** Every call that changes a move: start, cancel, request, decline, problem. */
export type TaskMoveWriteCall = Exclude<
  TaskMoveCall,
  { readonly op: "get" | "preview" }
>;

/**
 * Whether a start is on its way to Traycer cloud: the overview cannot be
 * closed then, since the move may already exist when the answer lands.
 */
export function useTaskMoveStarting(): boolean {
  return (
    useIsMutatingOf({
      mutationKey: taskMoveMutationKeys.send(),
      predicate: (mutation) => {
        const call = mutation.state.variables;
        return (
          typeof call === "object" &&
          call !== null &&
          "op" in call &&
          call.op === "start"
        );
      },
    }) > 0
  );
}

/**
 * Sends a call that changes a move and reads the move again. The answer is
 * the move as the server holds it, or its refusal; an unusable answer is the
 * mutation's error. `start` is safe to repeat: the app mints the move id.
 * `onAnswer` runs even when the surface that sent the call has closed.
 */
export function useTaskMoveSendMutation(
  onAnswer: ((answer: TaskMoveRead, call: TaskMoveWriteCall) => void) | null,
): UseMutationResult<TaskMoveRead, Error, TaskMoveWriteCall> {
  const session = useTaskMoveSession();
  const queryClient = useQueryClient();
  return useMutation<TaskMoveRead, Error, TaskMoveWriteCall>({
    mutationKey: taskMoveMutationKeys.send(),
    mutationFn: async (call) => {
      const result = await sendTaskMove(session.auth, call);
      if (result.kind === "move" || result.kind === "refused") return result;
      throw new TaskMoveUnavailableError();
    },
    onSuccess: (answer, call) => onAnswer?.(answer, call),
    onSettled: (_answer, _error, call) =>
      queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.move(session.viewerId, call.body.taskId),
      }),
  });
}
