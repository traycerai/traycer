import {
  taskMoveViaHttp,
  type TaskMoveCall,
  type TaskMoveResult,
} from "@traycer-clients/shared/host-client/task-move";
import {
  taskMovePlanSchema,
  type TaskMove,
  type TaskMovePlan,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { useEffect } from "react";
import {
  projectCollaborators,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { taskMoveFreezes } from "@/lib/task-move/task-move-progress";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { Cell, useCell, type CellReading } from "../../settings/machine/cell";
import { sandboxAccess } from "../../settings/machine/fleet";
import { Refusal } from "../writes";

export type MoveRead = Extract<TaskMoveResult, { kind: "move" | "refused" }>;
export type PreviewRead = Extract<
  TaskMoveResult,
  { kind: "preview" | "refused" }
>;
export type MoveWrite = Exclude<TaskMoveCall, { op: "get" | "preview" }>;

/** How often a move on screen, or one that freezes its task, is read again. */
const POLL_MS = 2_000;

const FAILED: Readonly<Record<MoveWrite["op"], string>> = {
  start: "Couldn't start the move. Try again.",
  cancel: "Couldn't cancel. Try again.",
  request: "Couldn't send the request. Try again.",
  decline: "Couldn't decline. Try again.",
};

/** A refusal is an answer. No usable answer throws. */
async function send(
  computer: ComputerClient,
  call: TaskMoveCall,
): Promise<TaskMoveResult> {
  const { accountReads } = computer;
  if (accountReads === undefined)
    throw new Refusal("This is a sample. Nothing was changed.");
  const { baseUrl, bearer, proxy } = await sandboxAccess(accountReads);
  return taskMoveViaHttp(
    baseUrl,
    bearer,
    proxy,
    accountReads.cloud.transport,
    call,
  );
}

function moveOf(result: TaskMoveResult): MoveRead {
  if (result.kind === "move" || result.kind === "refused") return result;
  throw new Error("The move could not be read");
}

export async function previewMove(
  computer: ComputerClient,
  taskId: string,
  plan: TaskMovePlan,
): Promise<PreviewRead> {
  const result = await send(computer, {
    op: "preview",
    body: { taskId, plan },
  });
  if (result.kind === "preview" || result.kind === "refused") return result;
  throw new Error("The move could not be read");
}

export function planKey(plan: TaskMovePlan): string {
  return JSON.stringify(plan);
}
export function planOf(key: string): TaskMovePlan {
  return taskMovePlanSchema.parse(JSON.parse(key));
}

interface TaskMoves {
  readonly move: Cell<MoveRead>;
  readonly people: Cell<EpicCollaboratorsView>;
  /** How many screens show the move now. */
  watching: number;
}

const held = new WeakMap<ComputerClient, Map<string, TaskMoves>>();

function movesOf(computer: ComputerClient, taskId: string): TaskMoves {
  const tasks = held.get(computer) ?? new Map<string, TaskMoves>();
  held.set(computer, tasks);
  const existing = tasks.get(taskId);
  if (existing !== undefined) return existing;
  const moves: TaskMoves = {
    watching: 0,
    move: new Cell(
      async () => moveOf(await send(computer, { op: "get", body: { taskId } })),
      (read) =>
        moves.watching > 0 ||
        (read?.kind === "move" && taskMoveFreezes(read.move))
          ? POLL_MS
          : null,
    ),
    people: new Cell(async () => {
      const { remote } = computer;
      if (remote === null) throw new Error("No computer to ask");
      const { collaborators } = await request(
        remote,
        "epic.listCollaborators",
        { epicId: taskId },
      );
      return projectCollaborators(collaborators);
    }, null),
  };
  tasks.set(taskId, moves);
  return moves;
}

export function moveCell(
  computer: ComputerClient,
  taskId: string,
): Cell<MoveRead> {
  return movesOf(computer, taskId).move;
}

/** Who the task is shared with, and the team that owns it. */
export function peopleCell(
  computer: ComputerClient,
  taskId: string,
): Cell<EpicCollaboratorsView> {
  return movesOf(computer, taskId).people;
}

/**
 * The task's newest move. It is read again while the move freezes the task,
 * and all the while a screen that shows the move is `watching`.
 */
export function useMove(
  computer: ComputerClient,
  taskId: string | null,
  watching: boolean,
): CellReading<MoveRead> {
  const known = taskId !== null && computer.accountReads !== undefined;
  useEffect(() => {
    if (!known || !watching) return;
    const moves = movesOf(computer, taskId);
    moves.watching += 1;
    void moves.move.refresh();
    return () => {
      moves.watching -= 1;
    };
  }, [computer, taskId, known, watching]);
  return useCell(known ? moveCell(computer, taskId) : null);
}

export function moveIn(read: MoveRead | null): TaskMove | null {
  return read?.kind === "move" ? read.move : null;
}

/** Changes the move and shows the server's answer everywhere it is read. */
export async function changeMove(
  computer: ComputerClient,
  call: MoveWrite,
): Promise<MoveRead> {
  const cell = moveCell(computer, call.body.taskId);
  try {
    const answer = moveOf(await send(computer, call));
    if (answer.kind === "move") cell.set(() => answer);
    return answer;
  } catch (error) {
    throw error instanceof Refusal ? error : new Refusal(FAILED[call.op]);
  } finally {
    void cell.reread();
  }
}
