import {
  factoryAppearance,
  type TaskListBadgeColor,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { TaskDeleteWorktreeCandidate } from "@/hooks/epic/use-task-delete-worktree-candidates-query";
import {
  runWorktreeCleanup,
  type WorktreeCleanupOutcome,
} from "@/lib/epics/run-worktree-cleanup";
import {
  HOST_UNKNOWN_OUTCOME_NOTICE,
  hostWriteFailureOutcome,
} from "@/lib/host/host-write-outcome";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { provenRemovable } from "@traycer-clients/shared/worktree/classify-worktree";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import type { ComputerClient } from "../../client";
import {
  call,
  homeOf,
  remoteOf,
  type Answer,
  type HostMethod,
  type Params,
  type Remote,
} from "./rpc";
import { beginTaskEdit, type TaskEdit } from "./task-edits";

/** A write that failed. `unknown` when the computer may still have done it. */
export class TaskWriteError extends Error {
  readonly unknown: boolean;
  constructor(message: string, unknown: boolean) {
    super(unknown ? HOST_UNKNOWN_OUTCOME_NOTICE : message);
    this.name = "TaskWriteError";
    this.unknown = unknown;
  }
}

const lines = new WeakMap<Remote, Map<HostMethod, Promise<unknown>>>();

/** Two presses on one control reach the computer in the order they were made. */
function inOrder<M extends HostMethod>(
  remote: Remote,
  method: M,
  params: Params<M>,
): Promise<Answer<M>> {
  const waiting = lines.get(remote) ?? new Map<HostMethod, Promise<unknown>>();
  lines.set(remote, waiting);
  const send = () => call(remote, method, params, null);
  const sent = (waiting.get(method) ?? Promise.resolve()).then(send, send);
  waiting.set(method, sent);
  return sent;
}

async function write<M extends HostMethod>(
  computer: ComputerClient,
  method: M,
  params: Params<M>,
  shown: { readonly epicIds: readonly string[]; readonly edit: TaskEdit },
  failed: string,
): Promise<Answer<M>> {
  const remote = remoteOf(homeOf(computer));
  const edits = shown.epicIds.map((id) =>
    beginTaskEdit(remote, id, shown.edit),
  );
  try {
    const answer = await inOrder(remote, method, params);
    edits.forEach((edit) => edit.accept());
    return answer;
  } catch (error) {
    edits.forEach((edit) => edit.refuse());
    throw writeError(error, method, remote, failed);
  }
}

function writeError(
  error: unknown,
  method: HostMethod,
  remote: Remote,
  failed: string,
): TaskWriteError {
  const outcome = hostWriteFailureOutcome(
    toHostRpcError(error, method),
    remote.hostId,
  );
  return new TaskWriteError(failed, outcome === "unknown");
}

export async function setTaskPinned(
  computer: ComputerClient,
  epicId: string,
  pinned: boolean,
): Promise<void> {
  await write(
    computer,
    "epic.setPinned",
    { epicId, pinned },
    { epicIds: [epicId], edit: { pinned } },
    pinned ? "Couldn’t pin this task." : "Couldn’t unpin this task.",
  );
}

export async function renameTask(
  computer: ComputerClient,
  epicId: string,
  title: string,
): Promise<void> {
  await write(
    computer,
    "epic.updateTitle",
    { epicDelta: { id: epicId, title, updatedAt: Date.now() } },
    { epicIds: [epicId], edit: { title } },
    "Couldn’t rename this task.",
  );
}

/** A new factory's badge takes `color`. A task has none. */
export async function setTaskKind(
  computer: ComputerClient,
  epicId: string,
  kind: TaskKind,
  color: TaskListBadgeColor | null,
): Promise<void> {
  await write(
    computer,
    "epic.setTaskKind",
    {
      epicId,
      kind,
      appearance: kind === "factory" ? factoryAppearance(color) : null,
    },
    { epicIds: [epicId], edit: { kind } },
    kind === "factory"
      ? "Couldn’t make this task a factory."
      : "Couldn’t make this factory a task.",
  );
}

export interface DeletedTasks {
  readonly deleted: readonly string[];
  readonly failed: readonly {
    readonly epicId: string;
    readonly message: string;
  }[];
  /** Settles once the chosen worktrees are done. Null when none were removed. */
  readonly worktrees: Promise<WorktreeCleanupOutcome> | null;
}

/**
 * Deletes tasks, then the chosen worktrees. A worktree goes only when every
 * task that owns it was deleted.
 */
export async function deleteTasks(
  computer: ComputerClient,
  epicIds: readonly string[],
  removeWorktrees: readonly TaskDeleteWorktreeCandidate[],
): Promise<DeletedTasks> {
  const remote = remoteOf(homeOf(computer));
  const edits = new Map(
    epicIds.map((id) => [id, beginTaskEdit(remote, id, { deleted: true })]),
  );
  let results: Answer<"epic.batchDelete">["results"];
  try {
    ({ results } = await inOrder(remote, "epic.batchDelete", {
      ids: [...epicIds],
    }));
  } catch (error) {
    edits.forEach((edit) => edit.refuse());
    throw writeError(
      error,
      "epic.batchDelete",
      remote,
      epicIds.length === 1
        ? "Couldn’t delete this task."
        : "Couldn’t delete these tasks.",
    );
  }
  const answers = new Map(results.map((result) => [result.taskId, result]));
  const deleted: string[] = [];
  const failed: { epicId: string; message: string }[] = [];
  for (const [epicId, edit] of edits) {
    const answer = answers.get(epicId);
    if (answer?.success) {
      edit.accept();
      deleted.push(epicId);
    } else {
      edit.refuse();
      failed.push({
        epicId,
        message: answer?.errorMessage ?? "The computer didn’t say why.",
      });
    }
  }
  const gone = new Set(deleted);
  const paths = removeWorktrees
    .filter((worktree) => worktree.ownerEpicIds.every((id) => gone.has(id)))
    .map((worktree) => worktree.worktreePath);
  return {
    deleted,
    failed,
    worktrees: paths.length
      ? runWorktreeCleanup(
          () => ({
            wsStreamClient: remote.streamClient,
            close: () => undefined,
          }),
          {
            hostId: remote.hostId,
            paths,
            source: "task_cleanup",
            epicId: undefined,
            stopOwnersPaths: new Set(),
          },
        )
      : null,
  };
}

const WORKTREES_A_PAGE = 8;
const MAX_WORKTREE_PAGES = 256;

/**
 * Worktrees on this computer that only these tasks use. It reads every page or
 * fails: a partial list could offer a worktree another task still owns.
 */
export async function readDeleteWorktrees(
  computer: ComputerClient,
  epicIds: readonly string[],
  signal: AbortSignal | null,
): Promise<readonly TaskDeleteWorktreeCandidate[]> {
  const remote = remoteOf(homeOf(computer));
  const going = new Set(epicIds);
  const found: TaskDeleteWorktreeCandidate[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < MAX_WORKTREE_PAGES; page++) {
    const answer: Answer<"worktree.listAllForHost"> = await call(
      remote,
      "worktree.listAllForHost",
      {
        includeActivity: true,
        activityPaths: null,
        cursor,
        limit: WORKTREES_A_PAGE,
        forceRefresh: false,
      },
      signal,
    );
    for (const entry of answer.worktrees)
      if (
        entry.resolvedAt !== null &&
        !entry.inUse &&
        entry.owners.length > 0 &&
        entry.owners.every((owner) => going.has(owner.epicId))
      )
        found.push({
          worktreePath: entry.worktreePath,
          repoLabel: entry.repoLabel,
          branch: entry.branch,
          uncommittedCount: entry.uncommittedCount,
          branchStatus: entry.branchStatus,
          ownerEpicIds: entry.owners.map((owner) => owner.epicId),
          provenRemovable: provenRemovable({ ...entry, owners: [] }),
        });
    cursor = answer.nextCursor;
    if (cursor === null) return found;
    if (seen.has(cursor)) break;
    seen.add(cursor);
  }
  throw new Error("Couldn’t read this computer’s worktrees.");
}
