import { useRef } from "react";
import { toast } from "sonner";
import type { UseQueryResult } from "@tanstack/react-query";
import { useServerClockSkew } from "@/lib/clock/use-server-clock-skew";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import {
  useTaskMoveQuery,
  isOpenMoveRequest,
  useTaskMoveSendMutation,
  type TaskMoveRead,
} from "@/hooks/task-move/use-task-move-calls";
import { displayPersonName } from "@/lib/identity/person-name";
import { taskMoveRequestRefusalSentence } from "@/lib/task-move/task-move-overview";
import {
  readGaveUp,
  requestOutcome,
  taskMoveEndedLine,
} from "@/lib/task-move/task-move-progress";
import type { TaskMoveAcceptTarget } from "@/stores/task-move/task-move-dialog-store";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";

/** A recipient can accept between showing Cancel and pressing it. */
export function useCancelMoveRequest(
  taskId: string,
  refetch: UseQueryResult<TaskMoveRead>["refetch"],
  stillCurrent: () => boolean,
  onAnswer: ((answer: TaskMoveRead) => void) | null,
) {
  const send = useTaskMoveSendMutation(onAnswer);
  const checking = useRef(false);
  async function cancelIfOpen(moveId: string) {
    const { data, isError } = await refetch();
    if (!stillCurrent()) return;
    if (isError || data?.kind !== "move") {
      toast("Couldn't check the request. Try again.");
      return;
    }
    if (data.move?.moveId === moveId && isOpenMoveRequest(data.move))
      await send
        .mutateAsync({ op: "cancel", body: { taskId, moveId } })
        .catch(() => {
          // The shared mutation reports write failures.
        });
  }
  function cancelRequest(moveId: string) {
    if (checking.current || send.isPending) return;
    checking.current = true;
    return cancelIfOpen(moveId).finally(() => {
      checking.current = false;
    });
  }
  return { send, cancelRequest };
}

export function useRequestDeadline(move: TaskMove | null): boolean {
  const { offsetMs } = useServerClockSkew();
  const at = move?.state === "requested" ? move.expiresAt : null;
  return useDeadlineReached(at === null ? null : at - (offsetMs ?? 0));
}

/**
 * Verifies an open `Team -> Person` request for its recipient.
 * `checking` turns false as soon as the server confirms the open request, allowing
 * `Decline` to be enabled immediately while Personal computers and preview load.
 */
export function useAcceptedRequest(
  target: TaskMoveAcceptTarget,
  taskTitle: string | null,
): {
  readonly checking: boolean;
  readonly selfRequest: boolean;
  readonly startedByViewer: boolean;
  readonly closedLine: string | null;
  readonly teamName: string | null;
  readonly retryPersonal: (() => void) | null;
  readonly personalEnvironmentId: string | null;
  readonly askedBy: string | null;
  readonly expiresAt: number | null;
} {
  const viewerId = useCloudChatViewerId();
  const read = useTaskMoveQuery(target.taskId, "review");
  const move = requestMoveOf(read.data, target.moveId);
  const fromId = move?.from.kind === "team" ? move.from.environmentId : null;
  const destination = useHandoffEnvironments(fromId);
  const members = useEnvironmentMembersList(fromId, fromId !== null).members;
  const startedByViewer = startedBy(move, viewerId);
  const closedLine = useRequestDeadline(move)
    ? "The deadline has passed."
    : acceptClosedLine(read.data, move, viewerId, {
        taskTitle,
        failed: readGaveUp(read),
        teamName: destination.teamName,
      });
  const open = move?.state === "requested" && closedLine === null;
  return {
    checking: !open && closedLine === null && !startedByViewer,
    selfRequest: Boolean(viewerId) && move?.requestedByUserId === viewerId,
    startedByViewer,
    closedLine,
    ...destination,
    ...askedOf(move, members),
  };
}

function useHandoffEnvironments(fromId: string | null) {
  const directory = useEnvironmentListQuery(true);
  const environments = directory.data?.environments ?? [];
  const team = environments.find(
    (environment) => environment.environmentId === fromId,
  );
  const personal = environments.find(
    (environment) => environment.kind === "personal",
  );
  const label = displayPersonName(team?.label);
  const teamName =
    label && label !== fromId && label !== team?.ownerId ? label : "the team";
  return {
    teamName: team || !directory.isPending ? teamName : null,
    retryPersonal:
      personal === undefined &&
      !directory.isFetching &&
      (directory.isError || directory.isSuccess)
        ? () => {
            void directory.refetch();
          }
        : null,
    personalEnvironmentId: personal?.environmentId ?? null,
  };
}

function askedOf(
  move: TaskMove | null,
  members: ReadonlyArray<{
    readonly userId: string;
    readonly displayName: string | null;
  }>,
): { readonly askedBy: string | null; readonly expiresAt: number | null } {
  if (move === null) return { askedBy: null, expiresAt: null };
  const asker = members.find(
    (member) => member.userId === move.requestedByUserId,
  );
  return {
    askedBy: displayPersonName(asker?.displayName),
    expiresAt: move.expiresAt,
  };
}

function requestMoveOf(
  read: TaskMoveRead | undefined,
  moveId: string,
): TaskMove | null {
  if (read?.kind !== "move") return null;
  return read.move?.moveId === moveId ? read.move : null;
}

function startedBy(move: TaskMove | null, viewerId: string): boolean {
  return (
    move !== null &&
    move.to.kind === "personal" &&
    move.to.userId === viewerId &&
    (move.state === "preparing" ||
      move.state === "committed" ||
      move.state === "done")
  );
}

function selfReturn(move: TaskMove, viewerId: string) {
  return (
    move.requestedByUserId === viewerId &&
    move.to.kind === "personal" &&
    move.to.userId === viewerId
  );
}

function acceptClosedLine(
  read: TaskMoveRead | undefined,
  move: TaskMove | null,
  viewerId: string,
  context: {
    readonly taskTitle: string | null;
    readonly failed: boolean;
    readonly teamName: string | null;
  },
): string | null {
  const team = context.teamName ?? "the team";
  if (context.failed) {
    return "This request couldn't be read. Try again in a moment.";
  }
  if (read === undefined) return null;
  if (read.kind === "refused") {
    return taskMoveRequestRefusalSentence(read.code, team);
  }
  if (move === null) {
    return taskMoveRequestRefusalSentence("MOVE_ENDED", team);
  }
  if (move.state === "cancelled") {
    if (selfReturn(move, viewerId)) return "The move was cancelled.";
    if (move.endReason === "cancelled") {
      return `${context.teamName ?? "The team"} cancelled the request.`;
    }
    return (
      requestOutcome(move, "You", context.taskTitle, team) ??
      taskMoveEndedLine(move, "You")
    );
  }
  if (startedBy(move, viewerId)) return null;
  if (move.state !== "requested") return "This request was already answered.";
  if (move.to.kind !== "personal" || move.to.userId !== viewerId) {
    return taskMoveRequestRefusalSentence("NOT_RECIPIENT", team);
  }
  return null;
}
