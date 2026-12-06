import type { EpicChatMigrationReason } from "@traycer/protocol/host/epic/status-subscribe";
import { OLDER_TASK_COMPUTER_NOTICE } from "@/lib/bots-in-tasks/older-computer";
import {
  createReportIssueContext,
  type ReportIssueContext,
} from "@/lib/report-issue-context";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

/** What the row at the top of a task says about its chats' update. */
export type ChatMigrationRowState =
  | { readonly kind: "older-computer"; readonly hostId: string }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "could-not-finish";
      readonly reason: EpicChatMigrationReason | null;
    }
  | {
      readonly kind: "leftovers";
      readonly unchecked: number;
      readonly setAside: number;
    };

const WAITING_COPY =
  "Some older chats are read-only for now. They update the next time Traycer restarts on its computer.";

const COULD_NOT_FINISH_COPY =
  "Couldn't finish updating this task's chats. The task is still usable.";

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
      return { kind: "waiting" };
    case "could-not-finish":
      return { kind: "could-not-finish", reason: lastFinished.reason };
    case "done": {
      const { unchecked, setAside } = lastFinished.counts;
      return unchecked === 0 && setAside === 0
        ? null
        : { kind: "leftovers", unchecked, setAside };
    }
  }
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
    case "waiting":
      return { text: WAITING_COPY, offersRetry: false, report: null };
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
        ...(state.unchecked > 0
          ? [`${chatCount(state.unchecked)} couldn't be checked.`]
          : []),
        ...(state.setAside > 0
          ? [`${chatCount(state.setAside)} couldn't be updated.`]
          : []),
      ].join(" ");
      return {
        text,
        offersRetry: state.unchecked > 0,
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
