import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type {
  WorktreeDeleteBatchOutputChannel,
  WorktreeDeleteBatchPhase,
  WorktreeDeleteDeclinedKind,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import type { WorktreeEntryScripts } from "@traycer/protocol/host/worktree-schemas";
import { WorktreeDeleteBatchStreamClient } from "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client";
import { worktreeDeleteDeclineMessage } from "@traycer-clients/shared/worktree/worktree-delete-decline-copy";
import { onAccountLeft } from "../../../auth/account-scope";
import { toast } from "../../../parts";
import type { Remote } from "../../controls";
import { Held } from "../cell";
import { listingOf } from "./listing";
import { plural, type Entry } from "./model";

/** Output past this is dropped from the top; the failure tail is kept apart. */
const MAX_LOG = 400;

const REATTACHED =
  "Reconnected without confirming this delete. Check the refreshed list to see whether this worktree was removed.";
const DROPPED_AFTER_START =
  "Lost connection to the host before this delete was confirmed. Check the refreshed list to see whether this worktree was removed.";
const DROPPED_BEFORE_START =
  "Lost connection to the host before the delete finished.";

export interface DeleteRun {
  readonly key: string;
  readonly hostId: string;
  readonly entry: Entry;
  /** The runs of one action share it. */
  readonly action: string;
  readonly bulk: boolean;
  readonly background: boolean;
  readonly status: "queued" | "running" | "done" | "failed";
  readonly hasTeardown: boolean;
  readonly phase: WorktreeDeleteBatchPhase | null;
  readonly log: readonly LogLine[];
  readonly declined: WorktreeDeleteDeclinedKind | null;
  readonly error: string | null;
  readonly errorTail: string | null;
  /** What still works there. Set when deleting it means stopping that. */
  readonly holders: readonly WorktreeBusyHolder[] | null;
}

interface LogLine {
  readonly id: number;
  readonly channel: WorktreeDeleteBatchOutputChannel;
  readonly text: string;
}

export interface Deletes {
  readonly runs: readonly DeleteRun[];
  /** The run whose progress or question is asked for on screen. */
  readonly front: string | null;
}

/** Deletes keep going whichever page is open, so they live outside all of them. */
export const deletes = new Held<Deletes>({ runs: [], front: null });

export interface DeleteTarget {
  readonly entry: Entry;
  readonly stopOwners: boolean;
}

const keyOf = (hostId: string, path: string) => `${hostId}\u0000${path}`;

export function isOver({ status }: DeleteRun): boolean {
  return status === "done" || status === "failed";
}

function change(key: string, next: (run: DeleteRun) => DeleteRun) {
  const { runs, front } = deletes.get();
  deletes.set({
    runs: runs.map((run) => (run.key === key ? next(run) : run)),
    front,
  });
}

/** A failure or question in a delete sent to the background comes back up. */
function finish(key: string, end: Partial<DeleteRun>) {
  const run = deletes.get().runs.find((other) => other.key === key);
  if (run === undefined || isOver(run)) return;
  const over: DeleteRun = { ...run, ...end };
  change(key, () => over);
  const asks = over.holders !== null;
  const resurfaces = run.background && over.status === "failed" && !run.bulk;
  if (asks || resurfaces) deletes.set({ ...deletes.get(), front: key });
}

/** One command deletes them all. A worktree already being deleted is left out. */
export function startDeletes(
  remote: Remote,
  asked: readonly DeleteTarget[],
  bulk: boolean,
) {
  const { hostId } = remote;
  const { runs: before, front } = deletes.get();
  const running = new Set(
    before.filter((run) => !isOver(run)).map((run) => run.key),
  );
  const targets = asked.filter(
    ({ entry }) => !running.has(keyOf(hostId, entry.worktreePath)),
  );
  if (targets.length === 0) return;
  const action = crypto.randomUUID();
  const started = targets.map(({ entry }): DeleteRun => ({
    key: keyOf(hostId, entry.worktreePath),
    hostId,
    entry,
    action,
    bulk,
    background: bulk,
    status: "queued",
    hasTeardown: false,
    phase: null,
    log: [],
    declined: null,
    error: null,
    errorTail: null,
    holders: null,
  }));
  const replaced = new Set(started.map((run) => run.key));
  deletes.set({
    runs: [...before.filter((run) => !replaced.has(run.key)), ...started],
    front: bulk ? front : started[0].key,
  });

  let client: WorktreeDeleteBatchStreamClient | null = null;
  const command = { ended: false };
  // A connection that dropped mid-way never hears how the rest settled.
  const end = (reason: string) => {
    if (command.ended) return;
    command.ended = true;
    client?.close();
    for (const { key } of started)
      finish(key, { status: "failed", error: reason });
    listingOf(remote).reread();
    sayOutcome(action);
  };
  try {
    client = new WorktreeDeleteBatchStreamClient({
      wsStreamClient: remote.streamClient,
      commandId: action,
      source: "settings",
      targets: targets.map(({ entry, stopOwners }) => ({
        worktreePath: entry.worktreePath,
        scripts: reviewedScripts(hostId, entry.worktreePath),
        stopOwners,
      })),
      callbacks: {
        onTargetStarted: (path, hasTeardown) =>
          change(keyOf(hostId, path), (run) => ({
            ...run,
            status: "running",
            hasTeardown,
          })),
        onTargetPhase: (path, phase) =>
          change(keyOf(hostId, path), (run) => ({ ...run, phase })),
        onTargetOutput: (path, channel, text) =>
          change(keyOf(hostId, path), (run) => ({
            ...run,
            log: [
              ...run.log.slice(1 - MAX_LOG),
              { id: (run.log.at(-1)?.id ?? 0) + 1, channel, text },
            ],
          })),
        onTargetComplete: (path, deleted, declined, errorTail) =>
          finish(
            keyOf(hostId, path),
            deleted
              ? { status: "done", phase: null }
              : {
                  status: "failed",
                  declined: declined ?? null,
                  error: worktreeDeleteDeclineMessage(declined ?? null, 1),
                  errorTail: errorTail ?? null,
                },
          ),
        onTargetFailed: (path, reason, { holders, errorTail }) => {
          const forced = targets.some(
            ({ entry, stopOwners }) =>
              entry.worktreePath === path && stopOwners,
          );
          finish(
            keyOf(hostId, path),
            !forced && holders !== undefined && holders.length > 0
              ? { status: "failed", phase: null, holders }
              : {
                  status: "failed",
                  error: reason,
                  errorTail: errorTail ?? null,
                },
          );
        },
        onCommandComplete: () => end(REATTACHED),
        onCommandFailed: end,
        onBackoffEntered: () => undefined,
        onConnectionStatus: ({ status, reason, startSent }) => {
          if (status !== "closed" || reason === null) return;
          end(startSent ? DROPPED_AFTER_START : DROPPED_BEFORE_START);
        },
      },
    });
    if (command.ended) client.close();
  } catch (error) {
    end(
      `Failed to start delete stream. ${error instanceof Error ? error.message : "Unknown error."}`,
    );
  }
}

/** Leaves a delete running, or forgets one that is over. */
export function leave(key: string) {
  const { runs } = deletes.get();
  const run = runs.find((other) => other.key === key);
  if (run === undefined) return;
  const rest = isOver(run)
    ? runs.filter((other) => other !== run)
    : runs.map((other) =>
        other === run ? { ...run, background: true } : other,
      );
  deletes.set({
    runs: rest,
    front:
      rest.find(
        (other) => other.hostId === run.hostId && other.holders !== null,
      )?.key ?? null,
  });
}

/** Forgets the deletes in the background that are over. */
export function dismissDeletes(hostId: string) {
  const { runs, front } = deletes.get();
  deletes.set({
    runs: runs.filter(
      (run) => run.hostId !== hostId || !run.background || !isOver(run),
    ),
    front,
  });
}

/** Forgets finished actions once none of their worktrees is listed any more. */
export function settleDeletes(hostId: string, listed: ReadonlySet<string>) {
  const { runs, front } = deletes.get();
  const standing = new Set(
    runs
      .filter(
        (run) => run.status !== "done" || listed.has(run.entry.worktreePath),
      )
      .map((run) => run.action),
  );
  const rest = runs.filter(
    (run) =>
      run.hostId !== hostId || !run.background || standing.has(run.action),
  );
  if (rest.length < runs.length) deletes.set({ runs: rest, front });
}

export interface DeleteSummary {
  readonly title: string;
  readonly detail: string;
  readonly active: boolean;
  readonly failed: number;
  readonly deleted: number;
  /** What each failure left behind, where the computer said. */
  readonly tails: readonly DeleteRun[];
}

/** The background deletes under way, or else the ones that ended last. */
export function summaryOf(runs: readonly DeleteRun[]): DeleteSummary | null {
  const background = runs.filter((run) => run.background);
  const underWay = new Set(
    background
      .filter((run) => !isOver(run) || run.holders !== null)
      .map((run) => run.action),
  );
  const last = background.at(-1)?.action;
  const scope = background.filter((run) =>
    underWay.size > 0 ? underWay.has(run.action) : run.action === last,
  );
  if (scope.length === 0) return null;
  const deleted = scope.filter((run) => run.status === "done").length;
  const failures = scope.filter(
    (run) => run.status === "failed" && run.holders === null,
  );
  const failed = failures.length;
  const active = underWay.size > 0;
  const counts = `${deleted}/${scope.length} deleted${failed > 0 ? `, ${failed} failed` : ""}`;
  const [reason] = failures;
  const shared =
    failed > 0 &&
    reason.declined !== null &&
    failures.every((run) => run.declined === reason.declined)
      ? worktreeDeleteDeclineMessage(reason.declined, failed)
      : null;
  return {
    title: active
      ? "Deleting worktrees"
      : failed === 0
        ? "Worktrees deleted"
        : deleted === 0
          ? "Couldn't delete worktrees"
          : "Some worktrees couldn't be deleted",
    detail: shared === null ? counts : `${counts}. ${shared}`,
    active,
    failed,
    deleted,
    tails: failures.filter((run) => run.errorTail !== null),
  };
}

const watching = new Map<string, number>();

/** While a page shows a computer's deletes, they need no toast. */
export function watchDeletes(hostId: string): () => void {
  watching.set(hostId, (watching.get(hostId) ?? 0) + 1);
  return () => {
    watching.set(hostId, (watching.get(hostId) ?? 1) - 1);
  };
}

function sayOutcome(action: string) {
  const runs = deletes.get().runs.filter((run) => run.action === action);
  const summary = summaryOf(runs);
  if (summary === null || summary.active) return;
  if ((watching.get(runs[0].hostId) ?? 0) > 0) return;
  toast(
    summary.failed === 0
      ? {
          message: `Deleted ${plural(summary.deleted, "worktree")}`,
          tone: "success",
        }
      : { message: `${summary.title}. ${summary.detail}`, tone: "error" },
  );
}

const scripts = new Map<string, WorktreeEntryScripts>();

/** The scripts looked over here for one worktree, sent along when it is deleted. */
export function reviewedScripts(
  hostId: string,
  path: string,
): WorktreeEntryScripts | null {
  return scripts.get(keyOf(hostId, path)) ?? null;
}

export function keepScripts(
  hostId: string,
  path: string,
  reviewed: WorktreeEntryScripts,
) {
  scripts.set(keyOf(hostId, path), reviewed);
}

onAccountLeft(() => {
  deletes.set({ runs: [], front: null });
  scripts.clear();
});
