import { useCallback, useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type {
  WorktreeDeleteBatchOutputChannel,
  WorktreeDeleteBatchPhase,
  WorktreeDeleteDeclinedKind,
  WorktreeInsideConsent,
  WorktreeInsideRefusal,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import {
  worktreeDeleteBegunMessage,
  worktreeDeleteDeclineMessage,
} from "@traycer-clients/shared/worktree/worktree-delete-decline-copy";
import type { WorktreeHostEntry } from "@traycer/protocol/host/index";
import type { WorktreeEntryScripts } from "@traycer/protocol/host/worktree-schemas";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { WorktreeDeleteBatchStreamClient } from "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { openOwnedDurableStreamClient } from "@/lib/host/owned-durable-stream-client";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import { folderName } from "@/components/worktree/worktree-pr-metadata-model";
import type { WorktreeDeleteStreamOpener } from "@/lib/host/use-worktree-delete-stream-transport";
import {
  Analytics,
  AnalyticsEvent,
  analyticsBlockerFromError,
} from "@/lib/analytics";
import { useAuthStore } from "@/stores/auth/auth-store";
import { botConfirmSkipped } from "@/stores/task-bots/bot-rules-list-store";

/** What a person has agreed to for one worktree. */
export interface WorktreeDeleteConsent {
  readonly stopOwners: boolean;
  readonly allowInside: readonly WorktreeInsideConsent[];
}

export const NO_WORKTREE_DELETE_CONSENT: WorktreeDeleteConsent = {
  stopOwners: false,
  allowInside: [],
};

/** A refusal that the person can answer with one more consent. */
export type WorktreeDeleteQuestion =
  | { readonly kind: "busy"; readonly holders: readonly WorktreeBusyHolder[] }
  | { readonly kind: "inside"; readonly refusal: WorktreeInsideRefusal };

export interface LogSegment {
  /** Monotonic per-run id (append-only), so React keys are stable. */
  readonly id: number;
  readonly channel: WorktreeDeleteBatchOutputChannel;
  readonly text: string;
}

export interface WorktreeDeleteRunState {
  readonly status: "queued" | "running" | "complete" | "failed";
  /** Whether a teardown step runs - known once the `started` frame arrives. */
  readonly hasTeardown: boolean;
  readonly activePhase: WorktreeDeleteBatchPhase | null;
  readonly log: readonly LogSegment[];
  readonly deleted: boolean;
  /**
   * Why the host left the worktree in place, when it said (`deleted: false`
   * from a host that negotiated `worktree.deleteBatchByPath@1.3`). `null` for
   * a deletion, a failure, and a host that did not say.
   */
  readonly declined: WorktreeDeleteDeclinedKind | null;
  readonly error: string | null;
  /** Bounded, scrubbed failure detail from a @1.4 batch stream. */
  readonly errorTail?: string;
  /** What this attempt was sent with. An answer to `question` adds to it. */
  readonly consent: WorktreeDeleteConsent;
  /**
   * Non-null means the GUI should ask this instead of showing the generic
   * error. `null` is also the old-host path (prose reason only).
   */
  readonly question: WorktreeDeleteQuestion | null;
}

const INITIAL_RUN: WorktreeDeleteRunState = {
  status: "running",
  hasTeardown: false,
  activePhase: null,
  log: [],
  deleted: false,
  declined: null,
  error: null,
  consent: NO_WORKTREE_DELETE_CONSENT,
  question: null,
};

const QUEUED_RUN: WorktreeDeleteRunState = {
  ...INITIAL_RUN,
  status: "queued",
};

const CONNECTION_LOST_MESSAGE =
  "Lost connection to the host before the delete finished.";
// A target the host settled while this client was disconnected. The host does
// not replay per-target frames on re-attach, so its individual outcome is
// genuinely unknown here - the refreshed list is the authority, and inventing
// "deleted" or "failed" for it would be a guess presented as a result.
const REATTACHED_MESSAGE =
  "Reconnected without confirming this delete. Check the refreshed list to see whether this worktree was removed.";
// The stream dropped or closed after the delete request was sent. It is never
// re-sent (a replay could delete again), so, as above, the refreshed list is
// the authority on whether this worktree was removed.
const DROPPED_AFTER_START_MESSAGE =
  "Lost connection to the host before this delete was confirmed. Check the refreshed list to see whether this worktree was removed.";

export interface WorktreeDeleteRunRecord {
  readonly key: string;
  readonly hostId: string;
  readonly batchKey: string | null;
  readonly target: WorktreeHostEntry;
  readonly run: WorktreeDeleteRunState;
  readonly backgrounded: boolean;
}

export interface WorktreeDeleteProgressSummary {
  /** Stable identities of the deletion actions included in this summary. */
  readonly scopeKeys: readonly string[];
  readonly total: number;
  readonly deleted: number;
  /** Folder names of worktrees that went along, inside a deleted one. */
  readonly deletedInside: readonly string[];
  readonly failed: number;
  readonly active: number;
  /**
   * The one reason every failed target was declined for, when the host named
   * one and they all agree; `null` otherwise (no decline kind, a thrown
   * failure among them, or different reasons that one line cannot carry).
   */
  readonly declinedKind: WorktreeDeleteDeclinedKind | null;
}

interface WorktreeDeleteRunStore {
  readonly runs: readonly WorktreeDeleteRunRecord[];
  readonly foregroundByHost: ReadonlyMap<string, string>;
  readonly begin: (input: {
    readonly key: string;
    readonly hostId: string;
    readonly batchKey: string | null;
    readonly target: WorktreeHostEntry;
    readonly run: WorktreeDeleteRunState;
    readonly backgrounded: boolean;
  }) => void;
  readonly updateRun: (
    key: string,
    updater: (run: WorktreeDeleteRunState) => WorktreeDeleteRunState,
  ) => void;
  readonly completeRun: (
    key: string,
    deleted: boolean,
    declined: WorktreeDeleteDeclinedKind | null,
    errorTail: string | undefined,
  ) => void;
  readonly failRun: (
    key: string,
    error: string,
    errorTail: string | undefined,
  ) => void;
  readonly setBackgrounded: (key: string, backgrounded: boolean) => void;
  readonly backgroundForegroundForHost: (hostId: string) => void;
  readonly clearTerminalBackgroundedForHost: (hostId: string) => void;
  readonly clearSettledSuccessesForHostIfQuiescent: (hostId: string) => void;
  readonly clearCompletedDeletedMissingFromList: (
    hostId: string,
    visibleWorktreePaths: ReadonlySet<string>,
  ) => void;
  readonly clear: (key: string) => void;
  readonly clearAll: () => void;
  readonly setQuestion: (key: string, question: WorktreeDeleteQuestion) => void;
}

const useWorktreeDeleteRunStore = create<WorktreeDeleteRunStore>((set) => ({
  runs: [],
  foregroundByHost: new Map(),
  begin: (input) =>
    set((state) => ({
      runs: upsertRun(state.runs, {
        key: input.key,
        hostId: input.hostId,
        batchKey: input.batchKey,
        target: input.target,
        run: input.run,
        backgrounded: input.backgrounded,
      }),
      foregroundByHost: input.backgrounded
        ? state.foregroundByHost
        : new Map(state.foregroundByHost).set(input.hostId, input.key),
    })),
  updateRun: (key, updater) =>
    set((state) => ({
      runs: state.runs.map((record) =>
        record.key === key ? { ...record, run: updater(record.run) } : record,
      ),
    })),
  completeRun: (key, deleted, declined, errorTail) => {
    // Emission rides the natural non-terminal -> terminal transition (state
    // read before the synchronous update); a replayed/duplicate settle can't
    // double-count and no reporting ledger is needed.
    const existing = useWorktreeDeleteRunStore
      .getState()
      .runs.find((candidate) => candidate.key === key);
    const wasTerminal =
      existing === undefined || worktreeRunIsTerminal(existing.run);
    set((state) => {
      const record = state.runs.find((candidate) => candidate.key === key);
      if (record === undefined) return state;
      const updated: WorktreeDeleteRunRecord = {
        ...record,
        run: {
          ...record.run,
          status: "complete",
          deleted,
          declined: deleted ? null : declined,
          errorTail: deleted ? undefined : errorTail,
          activePhase: null,
          question: null,
        },
      };
      return {
        runs: state.runs.map((candidate) =>
          candidate.key === key ? updated : candidate,
        ),
        // Re-surface a SINGLE backgrounded delete's modal on a soft failure so
        // the user sees why. A batch item (`batchKey !== null`) stays in the
        // background - popping a modal over the still-running siblings is the
        // bug we are avoiding; its failure shows in the progress strip/toast.
        foregroundByHost:
          record.backgrounded && !deleted && record.batchKey === null
            ? showDeleteResult(state, record)
            : state.foregroundByHost,
      };
    });
    if (!wasTerminal) {
      reportTerminalDeleteOutcome(
        key,
        useWorktreeDeleteRunStore.getState().runs,
      );
    }
  },
  failRun: (key, error, errorTail) => {
    const existing = useWorktreeDeleteRunStore
      .getState()
      .runs.find((candidate) => candidate.key === key);
    const wasTerminal =
      existing === undefined || worktreeRunIsTerminal(existing.run);
    set((state) => {
      const record = state.runs.find((candidate) => candidate.key === key);
      if (record === undefined) return state;
      if (record.run.status === "complete" || record.run.status === "failed") {
        return state;
      }
      return {
        runs: state.runs.map((candidate) =>
          candidate.key === key
            ? {
                ...candidate,
                run: {
                  ...candidate.run,
                  status: "failed",
                  error,
                  errorTail,
                  question: null,
                },
              }
            : candidate,
        ),
        // Same rule as `completeRun`: re-surface a single backgrounded delete's
        // modal on failure, but never pop one for a batch item - batch failures
        // surface non-modally in the progress strip/toast.
        foregroundByHost:
          record.backgrounded && record.batchKey === null
            ? showDeleteResult(state, record)
            : state.foregroundByHost,
      };
    });
    if (!wasTerminal) {
      reportTerminalDeleteOutcome(
        key,
        useWorktreeDeleteRunStore.getState().runs,
      );
    }
  },
  setBackgrounded: (key, backgrounded) =>
    set((state) => ({
      runs: state.runs.map((record) =>
        record.key === key ? { ...record, backgrounded } : record,
      ),
      foregroundByHost: backgrounded
        ? withoutForeground(state, key)
        : state.foregroundByHost,
    })),
  backgroundForegroundForHost: (hostId) =>
    set((state) => {
      const key = state.foregroundByHost.get(hostId);
      if (key === undefined) return state;
      const record = state.runs.find(
        (candidate) => candidate.key === key && candidate.hostId === hostId,
      );
      if (record === undefined || worktreeRunIsTerminal(record.run)) {
        return state;
      }
      return {
        runs: state.runs.map((candidate) =>
          candidate.key === key
            ? { ...candidate, backgrounded: true }
            : candidate,
        ),
        foregroundByHost: withoutForeground(state, key),
      };
    }),
  // Acknowledge path for the per-host progress strip: drop every settled
  // (deleted / failed / soft-failed) backgrounded run for the host so a batch
  // that finished with failures stops occupying the strip and the app-wide
  // toast.
  clearTerminalBackgroundedForHost: (hostId) =>
    set((state) => {
      const runs = state.runs.filter(
        (record) =>
          !(
            record.hostId === hostId &&
            record.backgrounded &&
            worktreeRunIsTerminal(record.run)
          ),
      );
      return retainRuns(state, runs);
    }),
  // Clear successful actions as a whole. A mixed result must retain its
  // successes alongside its failures until the user acknowledges it, including
  // when Settings closes or changes hosts.
  clearSettledSuccessesForHostIfQuiescent: (hostId) =>
    set((state) => {
      const hostBackgrounded = state.runs.filter(
        (record) => record.hostId === hostId && record.backgrounded,
      );
      const anyActive = hostBackgrounded.some(
        (record) => !worktreeRunIsTerminal(record.run),
      );
      if (anyActive) return state;
      const successfulGroups = successfulProgressGroupKeys(hostBackgrounded);
      const runs = state.runs.filter(
        (record) =>
          !(
            record.hostId === hostId &&
            record.backgrounded &&
            successfulGroups.has(progressGroupKey(record))
          ),
      );
      return retainRuns(state, runs);
    }),
  clearCompletedDeletedMissingFromList: (hostId, visibleWorktreePaths) =>
    set((state) => {
      const hostBackgrounded = state.runs.filter(
        (record) => record.hostId === hostId && record.backgrounded,
      );
      const successfulGroups = successfulProgressGroupKeys(hostBackgrounded);
      // Listing updates arrive after each removal. Keep the entire action's
      // tally until every target succeeds and disappears from the inventory;
      // pruning individual successes makes 1/3 fall back to 0/2 mid-delete.
      for (const record of hostBackgrounded) {
        if (visibleWorktreePaths.has(record.target.worktreePath)) {
          successfulGroups.delete(progressGroupKey(record));
        }
      }
      const runs = state.runs.filter(
        (record) =>
          record.hostId !== hostId ||
          !record.backgrounded ||
          !successfulGroups.has(progressGroupKey(record)),
      );
      return retainRuns(state, runs);
    }),
  clear: (key) =>
    set((state) =>
      retainRuns(
        state,
        state.runs.filter((record) => record.key !== key),
      ),
    ),
  clearAll: () => set({ runs: [], foregroundByHost: new Map() }),
  setQuestion: (key, question) =>
    set((state) => {
      const record = state.runs.find((candidate) => candidate.key === key);
      if (record === undefined) return state;
      return {
        runs: state.runs.map((candidate) =>
          candidate.key === key
            ? {
                ...candidate,
                run: {
                  ...candidate.run,
                  status: "failed",
                  question,
                  error: null,
                  activePhase: null,
                },
              }
            : candidate,
        ),
        foregroundByHost: showDeleteResult(state, record),
      };
    }),
}));

/**
 * Live command streams, keyed by command id. One entry per user action,
 * however many worktrees it covers.
 */
const commandRefs = new Map<string, { close(): void }>();

/**
 * Every target (host + worktree path) currently owned by a command. A target
 * inside a command has no stream of its own, yet starting a second delete for
 * it would be exactly the duplicate destructive action this set prevents.
 */
const activeTargetKeys = new Set<string>();

let activeCommandCount = 0;
const pendingSettledCallbacks = new Set<() => void>();

/**
 * Owns `worktree.deleteBatchByPath` command lifecycles for Settings deletes.
 * Each command is started imperatively from the confirm action (a user event,
 * fired exactly once) rather than a mount effect, so a StrictMode double-invoke
 * can never open the stream twice and trigger two server-side deletes.
 *
 * The run state is global to the Settings surface instead of section-local:
 * switching Settings sections or closing/reopening Settings must not abort a
 * backgrounded delete or lose its row/modal state.
 */
export function useWorktreeDeleteRun(
  hostId: string,
  openStreamTransport: WorktreeDeleteStreamOpener,
  onSettled: () => void,
): {
  readonly key: string | null;
  readonly target: WorktreeHostEntry | null;
  readonly run: WorktreeDeleteRunState | null;
  readonly backgrounded: boolean;
  readonly runs: readonly WorktreeDeleteRunRecord[];
  readonly start: (
    target: WorktreeHostEntry,
    scripts: WorktreeEntryScripts | null,
    consent: WorktreeDeleteConsent,
  ) => void;
  readonly startBatchBackgrounded: (
    targets: ReadonlyArray<WorktreeHostEntry>,
    scriptsByPath: ReadonlyMap<string, WorktreeEntryScripts>,
  ) => void;
  readonly clearCompletedDeletedMissingFromList: (
    visibleWorktreePaths: ReadonlySet<string>,
  ) => void;
  readonly background: () => void;
  readonly close: () => void;
  readonly dismissTerminalBackgrounded: () => void;
} {
  const { runs, foregroundKey, begin, setBackgrounded, clear } =
    useWorktreeDeleteRunStore(
      useShallow((state) => ({
        runs: state.runs,
        foregroundKey: state.foregroundByHost.get(hostId),
        begin: state.begin,
        setBackgrounded: state.setBackgrounded,
        clear: state.clear,
      })),
    );
  const clearCompletedDeletedMissingFromStore = useWorktreeDeleteRunStore(
    (state) => state.clearCompletedDeletedMissingFromList,
  );
  const onSettledRef = useRef(onSettled);
  useEffect(() => {
    onSettledRef.current = onSettled;
  }, [onSettled]);
  const press = useWritePress();

  const visibleRuns = runs.filter((record) => record.hostId === hostId);
  const visibleRecord =
    visibleRuns.find(
      (record) => record.key === foregroundKey && shouldShowProgress(record),
    ) ??
    pendingQuestion(visibleRuns, hostId, foregroundKey) ??
    null;

  const background = useCallback(() => {
    if (visibleRecord === null) return;
    setBackgrounded(visibleRecord.key, true);
  }, [setBackgrounded, visibleRecord]);

  // Dismisses the modal's record. A target inside a command has no socket of
  // its own, and closing the command's stream here would silence its SIBLINGS
  // - so the command keeps running and releases the key when the target
  // actually settles, which is both the detach-not-cancel contract and what
  // stops a dismissed modal from letting the same worktree be deleted twice
  // concurrently.
  const close = useCallback(() => {
    if (visibleRecord === null) return;
    clear(visibleRecord.key);
  }, [clear, visibleRecord]);

  const startDelete = useCallback(
    (
      targets: ReadonlyArray<WorktreeDeleteRequestTarget>,
      backgrounded: boolean,
      batchKey: string | null,
    ) => {
      // Freeze the settle callback at start so a host swap mid-delete can't
      // redirect the cache invalidation to the wrong host scope (the live
      // `onSettledRef` would otherwise rebind to the newly-selected host).
      // The action's stream opens on this press: it does not open once its
      // sign-in ended.
      const pressed = press();
      startWorktreeDeleteCommand({
        hostId,
        batchKey,
        backgrounded,
        targets,
        begin,
        openStreamTransport: openStreamTransport(pressed),
        signInEnded: () => writePressEnded(pressed),
        onSettled: onSettledRef.current,
      });
    },
    [begin, hostId, openStreamTransport, press],
  );
  const start = useCallback(
    (
      target: WorktreeHostEntry,
      scripts: WorktreeEntryScripts | null,
      consent: WorktreeDeleteConsent,
    ) => {
      startDelete(
        [{ target, scripts, consent, mayAnswerItself: true }],
        false,
        null,
      );
    },
    [startDelete],
  );
  const startBatchBackgrounded = useCallback(
    (
      targets: ReadonlyArray<WorktreeHostEntry>,
      scriptsByPath: ReadonlyMap<string, WorktreeEntryScripts>,
    ) => {
      startDelete(
        targets.map((target) => ({
          target,
          scripts: scriptsByPath.get(target.worktreePath) ?? null,
          consent: NO_WORKTREE_DELETE_CONSENT,
          mayAnswerItself: true,
        })),
        true,
        nextWorktreeDeleteBatchKey(hostId),
      );
    },
    [hostId, startDelete],
  );
  const clearCompletedDeletedMissingFromList = useCallback(
    (visibleWorktreePaths: ReadonlySet<string>): void => {
      clearCompletedDeletedMissingFromStore(hostId, visibleWorktreePaths);
    },
    [clearCompletedDeletedMissingFromStore, hostId],
  );
  const dismissTerminalBackgrounded = useCallback(() => {
    clearTerminalBackgroundedWorktreeDeletesForHost(hostId);
  }, [hostId]);

  return {
    key: visibleRecord?.key ?? null,
    target: visibleRecord?.target ?? null,
    run: visibleRecord?.run ?? null,
    backgrounded: visibleRecord?.backgrounded ?? false,
    runs: visibleRuns,
    start,
    startBatchBackgrounded,
    clearCompletedDeletedMissingFromList,
    background,
    close,
    dismissTerminalBackgrounded,
  };
}

export function __resetWorktreeDeleteRunForTests(): void {
  commandRefs.forEach((client) => client.close());
  commandRefs.clear();
  activeTargetKeys.clear();
  activeCommandCount = 0;
  pendingSettledCallbacks.clear();
  batchSequence = 0;
  useWorktreeDeleteRunStore.getState().clearAll();
}

interface WorktreeDeleteRequestTarget {
  readonly target: WorktreeHostEntry;
  readonly scripts: WorktreeEntryScripts | null;
  readonly consent: WorktreeDeleteConsent;
  /**
   * False once the app has answered for the person: a teardown script that
   * makes a new worktree every time would otherwise run again and again.
   */
  readonly mayAnswerItself: boolean;
}

interface StartWorktreeDeleteCommandInput {
  readonly hostId: string;
  readonly batchKey: string | null;
  readonly backgrounded: boolean;
  readonly targets: ReadonlyArray<WorktreeDeleteRequestTarget>;
  readonly begin: (input: {
    readonly key: string;
    readonly hostId: string;
    readonly batchKey: string | null;
    readonly target: WorktreeHostEntry;
    readonly run: WorktreeDeleteRunState;
    readonly backgrounded: boolean;
  }) => void;
  readonly openStreamTransport: (hostId: string) => DurableStreamTransport;
  readonly signInEnded: () => boolean;
  readonly onSettled: () => void;
}

/** The host's own text names folders and tells the person to move them. */
function unansweredInsideMessage(
  refusal: WorktreeInsideRefusal,
  signInEnded: boolean,
): string {
  const begun = worktreeDeleteBegunMessage(refusal);
  return signInEnded
    ? `Nothing was deleted, because you signed out before this delete finished.${begun}`
    : `Nothing was deleted, because a new worktree appeared inside this one.${begun} Delete it again to remove them all.`;
}

function questionOf(
  consent: WorktreeDeleteConsent,
  holders: readonly WorktreeBusyHolder[] | undefined,
  inside: WorktreeInsideRefusal | undefined,
): WorktreeDeleteQuestion | null {
  if (inside !== undefined) return { kind: "inside", refusal: inside };
  if (consent.stopOwners || holders === undefined || holders.length === 0)
    return null;
  return { kind: "busy", holders };
}

/**
 * The consent of the refused attempt, with a yes to its question added.
 * `always`: the yes also holds if more would be lost than the host just said.
 */
export function consentWithAnswer(
  consent: WorktreeDeleteConsent,
  question: WorktreeDeleteQuestion,
  always: boolean,
): WorktreeDeleteConsent {
  if (question.kind === "busy") return { ...consent, stopOwners: true };
  return {
    ...consent,
    allowInside: question.refusal.worktrees.map(({ path, mayLose }) => ({
      path,
      mayLose: always || mayLose,
    })),
  };
}

/** Read only while the press's sign-in holds, so it is the presser's choice. */
function alwaysAllowed(question: WorktreeDeleteQuestion): boolean {
  if (question.kind !== "inside") return false;
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return viewerId !== null && botConfirmSkipped(viewerId, "inner-worktrees");
}

/**
 * Opens ONE host-owned deletion command for a user action - a single delete or
 * a bulk selection alike. The host holds the action's identity, which is what
 * lets the work outlive this window and produce one completion notification
 * instead of N or zero.
 */
function startWorktreeDeleteCommand(
  input: StartWorktreeDeleteCommandInput,
): void {
  const targetKey = (path: string) => input.hostId + "\u0000" + path;
  const batchTargets = input.targets.filter(
    (item) => !activeTargetKeys.has(targetKey(item.target.worktreePath)),
  );
  if (batchTargets.length === 0) return;

  // A second attempt at the same path needs a fresh consent button.
  const commandId = crypto.randomUUID();
  const keyFor = (path: string) => commandId + "\u0000" + targetKey(path);
  const unsettled = new Set<string>();
  batchTargets.forEach((item) => {
    const path = item.target.worktreePath;
    unsettled.add(path);
    activeTargetKeys.add(targetKey(path));
    input.begin({
      key: keyFor(path),
      hostId: input.hostId,
      batchKey: input.batchKey,
      target: item.target,
      run: { ...QUEUED_RUN, consent: item.consent },
      backgrounded: input.backgrounded,
    });
  });

  const releaseTarget = (path: string) => {
    if (unsettled.delete(path)) activeTargetKeys.delete(targetKey(path));
  };
  activeCommandCount += 1;

  // A holder rather than a plain `let`: the settle happens inside callbacks the
  // stream client owns, and the post-build guard below has to read the value as
  // of THEN, not as of the last assignment the compiler can see.
  const command = { settled: false };
  /**
   * Ends the command and drives every target that never reported a terminal
   * frame into `unsettledReason`.
   *
   * That leftover set is NOT just an error path. The host does not replay
   * per-target frames to an observer that attached late, so a run that lost
   * its socket for a few seconds mid-batch legitimately reaches
   * `command.complete` with targets it never saw settle. Leaving them
   * non-terminal is what strands the progress strip, blocks the acknowledge
   * control, and stops settled successes from ever being pruned - so the
   * honest thing is to settle them as failures whose copy sends the user to
   * the refreshed list, which `onSettled` invalidates moments later.
   */
  const settleCommand = (unsettledReason: string): void => {
    if (command.settled) return;
    command.settled = true;
    activeCommandCount = Math.max(0, activeCommandCount - 1);
    closeCommandClient(commandId);
    unsettled.forEach((path) => {
      useWorktreeDeleteRunStore
        .getState()
        .failRun(keyFor(path), unsettledReason, undefined);
      releaseTarget(path);
    });
    pendingSettledCallbacks.add(input.onSettled);
    flushSettledCallbacksIfIdle();
  };

  try {
    const client = openOwnedDurableStreamClient(
      input.openStreamTransport,
      input.hostId,
      (wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>) =>
        new WorktreeDeleteBatchStreamClient({
          wsStreamClient,
          commandId,
          source: "settings",
          epicId: undefined,
          targets: batchTargets.map((item) => ({
            worktreePath: item.target.worktreePath,
            scripts: item.scripts,
            stopOwners: item.consent.stopOwners,
            allowInside: [...item.consent.allowInside],
          })),
          callbacks: {
            onTargetStarted: (worktreePath, hasTeardown) =>
              useWorktreeDeleteRunStore
                .getState()
                .updateRun(keyFor(worktreePath), (run) => ({
                  ...run,
                  status: "running",
                  hasTeardown,
                })),
            onTargetPhase: (worktreePath, phase) =>
              useWorktreeDeleteRunStore
                .getState()
                .updateRun(keyFor(worktreePath), (run) => ({
                  ...run,
                  activePhase: phase,
                })),
            onTargetOutput: (worktreePath, channel, chunk) =>
              useWorktreeDeleteRunStore
                .getState()
                .updateRun(keyFor(worktreePath), (run) => ({
                  ...run,
                  log: [
                    ...run.log,
                    { id: run.log.length, channel, text: chunk },
                  ],
                })),
            onTargetComplete: (worktreePath, deleted, declined, errorTail) => {
              const key = keyFor(worktreePath);
              useWorktreeDeleteRunStore
                .getState()
                .completeRun(key, deleted, declined ?? null, errorTail);
              releaseTarget(worktreePath);
            },
            onTargetFailed: (
              worktreePath,
              reason,
              { holders, inside, errorTail },
            ) => {
              const key = keyFor(worktreePath);
              const item = batchTargets.find(
                (candidate) => candidate.target.worktreePath === worktreePath,
              );
              // Whoever signed in since can't answer for the person who pressed.
              const ended = input.signInEnded();
              const question =
                item === undefined || ended
                  ? null
                  : questionOf(item.consent, holders, inside);
              const always = question !== null && alwaysAllowed(question);
              if (
                item !== undefined &&
                question !== null &&
                (!always || item.mayAnswerItself)
              ) {
                releaseTarget(worktreePath);
                const { runs, setQuestion } =
                  useWorktreeDeleteRunStore.getState();
                const record = runs.find((candidate) => candidate.key === key);
                if (record === undefined || !always) {
                  setQuestion(key, question);
                  return;
                }
                startWorktreeDeleteCommand({
                  ...input,
                  backgrounded: record.backgrounded,
                  targets: [
                    {
                      ...item,
                      consent: consentWithAnswer(item.consent, question, true),
                      mayAnswerItself: false,
                    },
                  ],
                });
                return;
              }
              useWorktreeDeleteRunStore
                .getState()
                .failRun(
                  key,
                  inside === undefined
                    ? reason
                    : unansweredInsideMessage(inside, ended),
                  errorTail,
                );
              releaseTarget(worktreePath);
            },
            // Terminal for the command. Anything still open here is a target
            // whose own frames were missed while this client was away.
            onCommandComplete: () => settleCommand(REATTACHED_MESSAGE),
            onCommandFailed: (reason) => settleCommand(reason),
            // The run waits through backoff as through any reconnect: only a
            // terminal close ends it.
            onBackoffEntered: () => {},
            onConnectionStatus: ({ status, reason, startSent }) => {
              // Only a terminal stream close BEFORE the command's terminal
              // frame ends it. A recoverable drop surfaces as "reconnecting",
              // and the batch client answers it by re-opening in observe mode
              // - which can re-attach to a live command but can never start
              // this one again. Once the start was sent, a close leaves the
              // targets' outcome unknown rather than failed.
              if (status !== "closed" || reason === null) return;
              settleCommand(
                startSent
                  ? DROPPED_AFTER_START_MESSAGE
                  : CONNECTION_LOST_MESSAGE,
              );
            },
          },
        }),
    );
    commandRefs.set(commandId, client);
    // A callback can settle the command DURING the build - in production the
    // handshake is async, but nothing in the contract promises that, and a
    // settle that ran before this registry entry existed would leave the
    // transport open with nobody holding it.
    if (command.settled) closeCommandClient(commandId);
  } catch (error) {
    settleCommand(startStreamErrorMessage(error));
  }
}

/**
 * Called exactly once per run's non-terminal -> terminal transition (the
 * store actions observe the transition inside their state update). A batch
 * emits when the member that just settled was its last non-terminal one.
 */
function reportTerminalDeleteOutcome(
  key: string,
  runs: readonly WorktreeDeleteRunRecord[],
): void {
  const record = runs.find((candidate) => candidate.key === key);
  if (record === undefined || !worktreeRunIsTerminal(record.run)) return;
  if (record.batchKey === null) {
    Analytics.getInstance().track(
      AnalyticsEvent.WorktreeDeleted,
      record.run.deleted
        ? { outcome: "succeeded", blocker: null }
        : {
            outcome: "failed",
            blocker: analyticsBlockerFromError(record.run.error),
          },
    );
    return;
  }
  const batch = runs.filter(
    (candidate) => candidate.batchKey === record.batchKey,
  );
  if (batch.some((candidate) => !worktreeRunIsTerminal(candidate.run))) {
    return;
  }
  const succeededCount = batch.filter(
    (candidate) => candidate.run.deleted,
  ).length;
  Analytics.getInstance().track(AnalyticsEvent.WorktreesBulkDeleted, {
    requested_count: batch.length,
    succeeded_count: succeededCount,
    failed_count: batch.length - succeededCount,
  });
}

export function useWorktreeDeleteProgressSummary(): WorktreeDeleteProgressSummary {
  // Select the records before summarizing so the nested `scopeKeys` array is
  // stable while the underlying records are unchanged. Returning a freshly
  // allocated nested array from the store selector would defeat `useShallow`.
  const backgroundedRuns = useWorktreeDeleteRunStore(
    useShallow((state) => state.runs.filter((record) => record.backgrounded)),
  );
  return useMemo(() => summarizeProgress(backgroundedRuns), [backgroundedRuns]);
}

export function summarizeWorktreeDeleteRuns(
  runs: readonly WorktreeDeleteRunRecord[],
): WorktreeDeleteProgressSummary {
  return summarizeProgress(runs.filter((record) => record.backgrounded));
}

export function backgroundForegroundWorktreeDeleteForHost(
  hostId: string,
): void {
  useWorktreeDeleteRunStore.getState().backgroundForegroundForHost(hostId);
}

export function clearTerminalBackgroundedWorktreeDeletesForHost(
  hostId: string,
): void {
  useWorktreeDeleteRunStore.getState().clearTerminalBackgroundedForHost(hostId);
}

export function clearSettledWorktreeDeleteSuccessesForHostIfQuiescent(
  hostId: string,
): void {
  useWorktreeDeleteRunStore
    .getState()
    .clearSettledSuccessesForHostIfQuiescent(hostId);
}

/**
 * Detail line shared by the in-panel progress strip and the app-wide progress
 * toast so the two surfaces cannot drift (e.g. one pluralizing "failed"). Reads
 * "2/5 deleted" or "2/5 deleted, 1 failed", followed by the reason when every
 * failure was declined for the same one. Worktrees that went along are named
 * apart, because the counts cover only the ones the person picked.
 */
export function worktreeDeleteProgressDetail(
  summary: WorktreeDeleteProgressSummary,
): string {
  const inside = summary.deletedInside;
  const base = `${summary.deleted}/${summary.total} deleted${
    inside.length === 0
      ? ""
      : `, plus ${inside.length === 1 ? "the one" : `the ${inside.length}`} inside: ${inside.join(", ")}`
  }`;
  if (summary.failed === 0) return base;
  const counts = `${base}, ${summary.failed} failed`;
  if (summary.declinedKind === null) return counts;
  return `${counts}. ${worktreeDeleteDeclineMessage(summary.declinedKind, summary.failed)}`;
}

function startStreamErrorMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : "Unknown error.";
  return `Failed to start delete stream. ${detail}`;
}

function closeCommandClient(commandId: string): void {
  const client = commandRefs.get(commandId);
  commandRefs.delete(commandId);
  client?.close();
}

function summarizeProgress(
  runs: readonly WorktreeDeleteRunRecord[],
): WorktreeDeleteProgressSummary {
  const scopedRuns = activeProgressScope(runs);
  const scopeKeys = [
    ...new Set(scopedRuns.map((record) => progressGroupKey(record))),
  ];
  const total = scopedRuns.length;
  const deletedRuns = scopedRuns.filter(
    (record) => record.run.status === "complete" && record.run.deleted,
  );
  const deleted = deletedRuns.length;
  const failed = scopedRuns.filter(
    (record) =>
      (record.run.status === "failed" && record.run.question === null) ||
      (record.run.status === "complete" && !record.run.deleted),
  ).length;
  return {
    scopeKeys,
    total,
    deleted,
    deletedInside: deletedRuns.flatMap(({ run }) =>
      run.consent.allowInside.map(({ path }) => folderName(path)),
    ),
    failed,
    active: Math.max(0, total - deleted - failed),
    declinedKind: sharedDeclinedKind(scopedRuns, failed),
  };
}

function sharedDeclinedKind(
  runs: readonly WorktreeDeleteRunRecord[],
  failedCount: number,
): WorktreeDeleteDeclinedKind | null {
  if (failedCount === 0) return null;
  const kinds = new Set<WorktreeDeleteDeclinedKind>();
  let declinedCount = 0;
  for (const record of runs) {
    if (record.run.status !== "complete" || record.run.deleted) continue;
    if (record.run.declined === null) continue;
    declinedCount += 1;
    kinds.add(record.run.declined);
  }
  // Every failure must be a named decline, and they must agree: a line that
  // named one reason for a batch that failed for several would be a guess.
  if (declinedCount !== failedCount || kinds.size !== 1) return null;
  const [kind] = kinds;
  return kind;
}

function worktreeRunIsTerminal(run: WorktreeDeleteRunState): boolean {
  return run.status === "complete" || run.status === "failed";
}

function activeProgressScope(
  runs: readonly WorktreeDeleteRunRecord[],
): readonly WorktreeDeleteRunRecord[] {
  const groups = progressGroups(runs);
  const activeGroups = groups.filter((group) =>
    group.some((record) => !worktreeRunIsTerminal(record.run)),
  );
  if (activeGroups.length > 0) {
    return activeGroups.flatMap((group) => group);
  }
  if (groups.length === 0) return [];
  return groups[groups.length - 1];
}

function progressGroups(
  runs: readonly WorktreeDeleteRunRecord[],
): ReadonlyArray<ReadonlyArray<WorktreeDeleteRunRecord>> {
  const groups = new Map<string, WorktreeDeleteRunRecord[]>();
  runs.forEach((record) => {
    const key = progressGroupKey(record);
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, [record]);
      return;
    }
    existing.push(record);
  });
  return [...groups.values()];
}

function progressGroupKey(record: WorktreeDeleteRunRecord): string {
  return record.batchKey ?? record.key;
}

function successfulProgressGroupKeys(
  runs: readonly WorktreeDeleteRunRecord[],
): Set<string> {
  return new Set(
    progressGroups(runs)
      .filter((group) =>
        group.every(
          (record) => record.run.status === "complete" && record.run.deleted,
        ),
      )
      .map((group) => progressGroupKey(group[0])),
  );
}

function flushSettledCallbacksIfIdle(): void {
  if (activeCommandCount > 0) return;
  const callbacks = [...pendingSettledCallbacks];
  pendingSettledCallbacks.clear();
  callbacks.forEach((callback) => callback());
}

function upsertRun(
  runs: readonly WorktreeDeleteRunRecord[],
  next: WorktreeDeleteRunRecord,
): readonly WorktreeDeleteRunRecord[] {
  const sameTarget = (record: WorktreeDeleteRunRecord) =>
    record.hostId === next.hostId &&
    record.target.worktreePath === next.target.worktreePath;
  if (!runs.some(sameTarget)) return [...runs, next];
  return runs.map((record) => (sameTarget(record) ? next : record));
}

function showDeleteResult(
  state: WorktreeDeleteRunStore,
  record: WorktreeDeleteRunRecord,
) {
  const { hostId, key } = record;
  const pending = pendingQuestion(
    state.runs,
    hostId,
    state.foregroundByHost.get(hostId),
  );
  return new Map(state.foregroundByHost).set(hostId, pending?.key ?? key);
}

function withoutForeground(state: WorktreeDeleteRunStore, key: string) {
  return new Map(
    [...state.foregroundByHost].filter(([, visible]) => visible !== key),
  );
}

function retainRuns(
  state: WorktreeDeleteRunStore,
  runs: readonly WorktreeDeleteRunRecord[],
) {
  if (runs.length === state.runs.length) return state;
  const foregroundByHost = new Map(state.foregroundByHost);
  for (const [hostId, key] of foregroundByHost) {
    if (!runs.some((record) => record.key === key))
      foregroundByHost.delete(hostId);
  }
  return { runs, foregroundByHost };
}

function pendingQuestion(
  runs: readonly WorktreeDeleteRunRecord[],
  hostId: string,
  foregroundKey: string | undefined,
): WorktreeDeleteRunRecord | undefined {
  let first: WorktreeDeleteRunRecord | undefined;
  for (const record of runs) {
    if (record.hostId !== hostId || record.run.question === null) continue;
    if (record.key === foregroundKey) return record;
    first ??= record;
  }
  return first;
}

function shouldShowProgress(record: WorktreeDeleteRunRecord): boolean {
  if (!record.backgrounded) return true;
  return (
    record.run.status === "failed" ||
    (record.run.status === "complete" && !record.run.deleted)
  );
}

let batchSequence = 0;

function nextWorktreeDeleteBatchKey(hostId: string): string {
  batchSequence += 1;
  return `${hostId}\u0000batch\u0000${batchSequence}`;
}
