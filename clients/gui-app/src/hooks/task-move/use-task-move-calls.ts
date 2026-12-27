import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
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

/** How often an open move dialog reads the move again. */
const TASK_MOVE_POLL_MS = 2_000;

/** How often a window whose computer does not serve the task asks again. */
const TASK_MOVE_ASK_MS = 60_000;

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

function moveStaleTime(poll: boolean | "while-moving" | "each-minute"): number {
  if (poll === true) return 0;
  return poll === "each-minute" ? TASK_MOVE_ASK_MS : 30_000;
}

/**
 * The task's newest move. `poll` reads it every 2 seconds, for a surface that
 * shows the move while it is on screen; `"while-moving"` only while the move
 * freezes the task; `"each-minute"` does that too, and otherwise asks once a
 * minute at most. Nothing polls once the window is hidden.
 */
export function useTaskMoveQuery(
  taskId: string | null,
  poll: boolean | "while-moving" | "each-minute",
): UseQueryResult<TaskMoveRead> {
  const session = useTaskMoveSession();
  return useQuery(
    // `auth` is the session of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<TaskMoveRead>({
      queryKey: taskMoveQueryKeys.move(session.viewerId, taskId ?? ""),
      meta: signInReadMeta(session.viewerId, null),
      enabled: session.ready && taskId !== null && taskId.length > 0,
      retry: false,
      staleTime: moveStaleTime(poll),
      refetchInterval: (query) => {
        if (
          poll === true ||
          (poll !== false &&
            query.state.data?.kind === "move" &&
            taskMoveFreezes(query.state.data.move))
        )
          return TASK_MOVE_POLL_MS;
        return poll === "each-minute" ? TASK_MOVE_ASK_MS : false;
      },
      refetchIntervalInBackground: false,
      queryFn: async () => {
        if (taskId === null) throw new Error(UNAVAILABLE);
        const result = await sendTaskMove(session.auth, {
          op: "get",
          body: { taskId },
        });
        if (result.kind === "move" || result.kind === "refused") return result;
        throw new Error(UNAVAILABLE);
      },
    }),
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
  if (taskId === null || query.isError) return false;
  const read = query.data;
  if (read === undefined) return null;
  if (read.kind !== "move" || !read.startsAllowed) return false;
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
        if (plan === null) throw new Error(UNAVAILABLE);
        const result = await sendTaskMove(session.auth, {
          op: "preview",
          body: { taskId, plan },
        });
        if (result.kind === "preview" || result.kind === "refused") {
          return result;
        }
        throw new Error(UNAVAILABLE);
      },
    }),
  );
}

/** Every call that changes a move: start, cancel, request, decline. */
export type TaskMoveWriteCall = Exclude<
  TaskMoveCall,
  { readonly op: "get" | "preview" }
>;

function useTaskMoveMutationActive(op: TaskMoveWriteCall["op"]): boolean {
  return (
    useIsMutatingOf({
      mutationKey: taskMoveMutationKeys.send(),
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
 * Whether a decline is on its way to Traycer cloud: the accept dialog stays
 * locked so refusal feedback is never lost on unmount.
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
      throw new Error(UNAVAILABLE);
    },
    onSuccess: (answer, call) => {
      if (answer.kind === "move") {
        queryClient.setQueryData(
          taskMoveQueryKeys.move(session.viewerId, call.body.taskId),
          answer,
        );
      }
      overMenu(() => onAnswer?.(answer, call));
    },
    onError: (_error, call) => {
      overMenu(() => toast.error(WRITE_FAILURE_LINES[call.op]));
    },
    onSettled: (_answer, _error, call) =>
      queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.move(session.viewerId, call.body.taskId),
      }),
  });
}
