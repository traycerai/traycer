import type { EpicChatMigrationReason } from "@traycer/protocol/host/epic/status-subscribe";
import { WAITING_FOR_CHAT_CREATION } from "./migration-wait-copy";
import { OLDER_TASK_COMPUTER_NOTICE } from "@/lib/bots-in-tasks/older-computer";
import { TASK_CHATS_UPDATING_SENTENCE } from "@/lib/chats/task-updating-copy";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

/** How many of a task's old chats are updated, of how many (the host's tally). */
export interface ChatMigrationProgress {
  readonly done: number;
  readonly total: number;
}

/** What the row at the top of a task says about its chats' update. */
export type ChatMigrationRowState =
  | { readonly kind: "older-computer"; readonly hostId: string }
  | {
      readonly kind: "updating";
      readonly progress: ChatMigrationProgress | null;
    }
  /** A run just ended with nothing left over: said for a few seconds. */
  | { readonly kind: "updated"; readonly progress: ChatMigrationProgress }
  | { readonly kind: "waiting"; readonly newChats: boolean }
  | {
      readonly kind: "could-not-finish";
      readonly reason: EpicChatMigrationReason | null;
    }
  | {
      readonly kind: "leftovers";
      readonly unchecked: number;
      readonly canRetry: boolean;
      readonly setAside: number;
      readonly progress: ChatMigrationProgress | null;
    };

const WAITING_COPY =
  "Some older chats are read-only until the update finishes.";

/**
 * The row's own words for a task that stays usable; its progress window says
 * them too.
 */
export const TASK_STILL_USABLE_COPY = "The task is still usable.";

const COULD_NOT_FINISH_COPY = `Couldn't finish updating this task's chats. ${TASK_STILL_USABLE_COPY}`;

/**
 * The row for the last finished result, or `null` when there is nothing to
 * say: no result yet, or a finished run that left nothing behind. A task whose
 * own computer (`olderTaskHostId`) runs an older Traycer says that first: such
 * a host sends no result, and nothing can be typed into the task from here.
 */
export function chatMigrationRowState(
  lastFinished: ChatMigrationResult | null,
  olderTaskHostId: string | null,
): ChatMigrationRowState | null {
  if (olderTaskHostId !== null) {
    return { kind: "older-computer", hostId: olderTaskHostId };
  }
  if (lastFinished === null) return null;
  switch (lastFinished.outcome) {
    case "updating":
      return null;
    case "waiting-for-next-open":
      return { kind: "waiting", newChats: false };
    case "could-not-finish":
      return { kind: "could-not-finish", reason: lastFinished.reason };
    case "done": {
      const { unchecked, setAside } = lastFinished.counts;
      return unchecked === 0 && setAside === 0
        ? null
        : {
            kind: "leftovers",
            unchecked,
            canRetry: lastFinished.uncheckedChatIds.some(
              (entry) => entry.reason === "unreachable",
            ),
            setAside,
            progress: lastFinished.progress ?? null,
          };
    }
  }
}

/** Readiness can change while the last result stays put. A file can
 * also hold new chats before there is a first run to report. */
export function chatMigrationRowForReadiness(
  state: ChatMigrationRowState | null,
  result: ChatMigrationResult | null,
): ChatMigrationRowState | null {
  if (
    result?.chatCreateReadiness === "file-converting" &&
    (state === null ||
      state.kind === "waiting" ||
      state.kind === "updating" ||
      state.kind === "updated")
  )
    return { kind: "waiting", newChats: true };
  return state;
}

/**
 * The row while a run is still going after a moment (`runShown`, from
 * `useChatMigrationRun`): it says the chats are being updated until the run
 * ends, in place of the last result. An older computer's notice still comes
 * first.
 */
export function chatMigrationRowStateWhileRunning(
  state: ChatMigrationRowState | null,
  run: { readonly progress: ChatMigrationProgress | null } | null,
): ChatMigrationRowState | null {
  if (run === null || state?.kind === "older-computer") return state;
  return { kind: "updating", progress: run.progress };
}

/**
 * The row just after a run this window saw ended with nothing left over
 * (`useChatMigrationResultShown`): how many chats it updated, for a few
 * seconds, where the row would otherwise say nothing.
 */
export function chatMigrationRowStateWithResult(
  state: ChatMigrationRowState | null,
  justUpdated: ChatMigrationProgress | null,
): ChatMigrationRowState | null {
  if (state !== null || justUpdated === null) return state;
  return { kind: "updated", progress: justUpdated };
}

/**
 * How many of the task's old chats are updated: "12 chats updated." once
 * all are, else "3 of 12 chats updated."
 */
export function chatMigrationProgressLine(
  progress: ChatMigrationProgress,
): string {
  return progress.done === progress.total
    ? `${chatCount(progress.total)} updated.`
    : `${String(progress.done)} of ${chatCount(progress.total)} updated.`;
}

/** What the row shows for a state. */
export interface ChatMigrationRowCopy {
  readonly text: string;
  /** Whether a new run could change the state: Try again applies. */
  readonly offersRetry: boolean;
  /** `null`: nothing went wrong to report (waiting finishes on its own). */
  readonly report: ReportIssueContext | null;
}

export function chatMigrationRowCopy(
  state: ChatMigrationRowState,
): ChatMigrationRowCopy {
  switch (state.kind) {
    case "older-computer":
      return {
        text: OLDER_TASK_COMPUTER_NOTICE,
        offersRetry: false,
        report: null,
      };
    case "updating":
      return {
        text:
          state.progress === null
            ? TASK_CHATS_UPDATING_SENTENCE
            : `${TASK_CHATS_UPDATING_SENTENCE} ${chatMigrationProgressLine(state.progress)}`,
        offersRetry: false,
        report: null,
      };
    case "updated":
      return {
        text: chatMigrationProgressLine(state.progress),
        offersRetry: false,
        report: null,
      };
    case "waiting":
      return {
        text: state.newChats ? WAITING_FOR_CHAT_CREATION : WAITING_COPY,
        offersRetry: false,
        report: null,
      };
    case "could-not-finish":
      return {
        text: COULD_NOT_FINISH_COPY,
        offersRetry: true,
        report: report(
          COULD_NOT_FINISH_COPY,
          state.reason === null
            ? "chat-migration:could-not-finish"
            : `chat-migration:could-not-finish:${state.reason}`,
        ),
      };
    case "leftovers": {
      const text = [
        ...(state.progress === null
          ? []
          : [chatMigrationProgressLine(state.progress)]),
        ...(state.unchecked > 0
          ? [`${chatCount(state.unchecked)} couldn't be checked.`]
          : []),
        ...(state.setAside > 0
          ? [`${chatCount(state.setAside)} couldn't be updated.`]
          : []),
      ].join(" ");
      return {
        text,
        offersRetry: state.canRetry,
        report: report(text, "chat-migration:done"),
      };
    }
  }
}

function chatCount(count: number): string {
  return count === 1 ? "1 chat" : `${String(count)} chats`;
}

function report(message: string, code: string): ReportIssueContext {
  return createReportIssueContext({
    title: "Couldn't finish updating this task's chats",
    message,
    code,
    source: "chat-migration",
  });
}
