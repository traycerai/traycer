import { readConfigurationMembers } from "@traycer-clients/shared/environment/configuration-members";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useState } from "react";
import {
  displayPersonName,
  endsTaskMoveRequest,
  taskMoveRefusalSentence,
  taskMoveRequestRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import { taskMoveEndedLine } from "@/lib/task-move/task-move-progress";
import type { ComputerClient } from "../../../client";
import { readTeam } from "../../settings/account/members";
import { Cell, useCell } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { PrimaryButton } from "../../shell/controls";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { toast } from "../../shell/toast";
import { failureText, Refusal } from "../writes";
import { changeMove, moveIn, useMove, type MoveRead } from "./calls";
import { Busy, MovePage } from "./parts";
import { openReview, type Review } from "./reads";
import { MoveReview, type Asked } from "./Review";
import { useTaskTitle } from "./title";

/** Shows a request to take a task over, over whatever is in front. */
export function openMoveRequest(
  navigator: Navigator,
  computer: ComputerClient,
  taskId: string,
  moveId: string,
): void {
  navigator.present({
    title: "Move request",
    detents: "full",
    render: () => (
      <MoveRequest computer={computer} taskId={taskId} moveId={moveId} />
    ),
  });
}

/** Whether the person has already accepted, here or on another device. */
function accepted(move: TaskMove | null, viewerId: string): boolean {
  return (
    move !== null &&
    move.to.kind === "personal" &&
    move.to.userId === viewerId &&
    (move.state === "preparing" ||
      move.state === "committed" ||
      move.state === "done")
  );
}

/** Why the request can no longer be answered, or null while it can be. */
function closedLine(
  read: MoveRead | null,
  move: TaskMove | null,
  viewerId: string,
  failed: boolean,
  teamName: string | null,
): string | null {
  if (failed) return "This request couldn't be read. Try again in a moment.";
  if (read === null) return null;
  const team = teamName ?? "the team";
  if (read.kind === "refused")
    return taskMoveRequestRefusalSentence(read.code, team);
  if (move === null) return taskMoveRequestRefusalSentence("MOVE_ENDED", team);
  if (move.state === "cancelled")
    return move.endReason === "cancelled"
      ? `${teamName ?? "The team"} cancelled the request.`
      : taskMoveEndedLine(move, "You");
  if (accepted(move, viewerId)) return null;
  if (move.state !== "requested") return "This request was already answered.";
  return move.to.kind === "personal" && move.to.userId === viewerId
    ? null
    : taskMoveRequestRefusalSentence("NOT_RECIPIENT", team);
}

/**
 * A team's request that the person take one of its tasks over: the review of
 * the move with Accept and Decline, or why it can no longer be answered. The
 * content of a sheet or a pushed screen. The task need not be open.
 */
export function MoveRequest({
  computer,
  taskId,
  moveId,
}: {
  computer: ComputerClient;
  taskId: string;
  moveId: string;
}) {
  const go = useNavigator();
  const viewerId = computer.remote?.userId ?? "";
  const title = useTaskTitle(computer, taskId) ?? "this task";
  const read = useMove(computer, taskId, true);
  const newest = moveIn(read.data);
  const move = newest?.moveId === moveId ? newest : null;
  const environments = useCell(fleetOf(computer).environments).data ?? [];
  const fromId = move?.from.kind === "team" ? move.from.environmentId : null;
  const team =
    environments.find((row) => row.environmentId === fromId)?.label ?? null;
  const personalId =
    environments.find((row) => row.kind === "personal")?.environmentId ?? null;
  const askedBy = useAsker(computer, fromId, move?.requestedByUserId ?? null);
  const [endedLine, setEndedLine] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  if (review === null && personalId !== null)
    setReview(
      openReview(
        computer,
        { id: taskId, title },
        { environmentId: personalId, name: "Personal", toPerson: true },
        moveId,
      ),
    );

  const closed =
    endedLine ??
    closedLine(
      read.data,
      move,
      viewerId,
      read.failed && read.data === null,
      team,
    );
  const open = move?.state === "requested" || accepted(move, viewerId);
  if (closed !== null)
    return (
      <MovePage
        title="Move request"
        body={closed}
        buttons={
          <PrimaryButton
            label="Close"
            kind="secondary"
            onPress={() => go.back()}
          />
        }
      >
        {null}
      </MovePage>
    );
  if (!open || review === null)
    return (
      <MovePage
        title="Move request"
        body={null}
        buttons={
          <PrimaryButton
            label="Close"
            kind="secondary"
            onPress={() => go.back()}
          />
        }
      >
        <Busy label="Checking the request" />
      </MovePage>
    );

  const refused: Asked["refused"] = (code) => {
    if (!endsTaskMoveRequest(code)) return false;
    setEndedLine(taskMoveRequestRefusalSentence(code, team ?? "the team"));
    return true;
  };
  async function decline() {
    setDeclining(true);
    try {
      const answer = await changeMove(computer, {
        op: "decline",
        body: { taskId, moveId },
      });
      if (answer.kind === "refused") {
        if (!refused(answer.code))
          toast({
            tone: "error",
            message: taskMoveRefusalSentence(answer.code, team ?? "the team"),
          });
        return;
      }
      go.dismissAll();
      toast({ message: "You declined the move. Nothing changed." });
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn't decline. Try again."),
      });
    } finally {
      setDeclining(false);
    }
  }
  return (
    <MoveReview
      review={{ ...review, task: { id: taskId, title } }}
      asked={{
        fromTeam: team,
        by: askedBy,
        expiresAt: move?.expiresAt ?? null,
        declining,
        decline: () => void decline(),
        refused,
      }}
    />
  );
}

/** The name of the team Admin who asked, once the team's members are read. */
function useAsker(
  computer: ComputerClient,
  environmentId: string | null,
  userId: string | null,
): string | null {
  const [held, setHeld] = useState<{
    readonly environmentId: string;
    readonly names: Cell<ReadonlyMap<string, string>>;
  } | null>(null);
  if (environmentId !== null && held?.environmentId !== environmentId)
    setHeld({
      environmentId,
      names: new Cell<ReadonlyMap<string, string>>(async () => {
        const { accountReads } = computer;
        if (accountReads === undefined) throw new Refusal("Not signed in");
        const { members } = await readTeam((cursor) =>
          readConfigurationMembers(
            accountReads.cloud,
            environmentId,
            cursor,
            null,
          ),
        );
        return new Map(
          members.flatMap((member) => {
            const name = displayPersonName(member.displayName);
            return name === null ? [] : [[member.userId, name] as const];
          }),
        );
      }, null),
    });
  const names = useCell(held?.names ?? null).data;
  return userId === null ? null : (names?.get(userId) ?? null);
}
