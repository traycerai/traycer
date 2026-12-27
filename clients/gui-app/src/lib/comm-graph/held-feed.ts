/**
 * What a task's graph and office read of its messages: the held stretch of
 * every feed the task has, as one list, and the position to draw it at.
 *
 * It is one value, so the rows and the position always belong together. The
 * position the person or play ASKED for is the timeline store's `cursor`. The
 * one here follows it as soon as its messages are held, and until then the
 * last complete picture stays.
 */
import type { ChatKind } from "@traycer/protocol/host/bot/schemas";
import type {
  CommGraphEvent,
  CommGraphHostState,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";

/** What the cloud can tell this reader about one chat a page's rows name. */
export type StretchChat =
  | {
      readonly result: "card";
      readonly taskId: string;
      readonly chatId: string;
      readonly named: boolean;
      readonly title: string | null;
      readonly tenantKind: "chat" | "tui-agent";
      readonly kind: ChatKind | null;
      readonly parentChatId: string | null;
      readonly ownerUserId: string;
      readonly hostId: string;
      readonly harnessId: string | null;
      readonly archived: boolean;
      readonly archivedAt: number | null;
      readonly createdAt: number;
    }
  | {
      readonly result: "unknown";
      /** `null` where the row does not settle which task the chat is in. */
      readonly taskId: string | null;
      readonly chatId: string;
      readonly named: boolean;
    };

/** Where the asked position stands. */
export type CommGraphHeldState =
  /** Its messages are held: `position` is the asked one. */
  | "ready"
  | "loading"
  /** Every computer that was asked failed. `retry` asks again. */
  | "failed"
  /** Every computer that could be asked needs an update. */
  | "unsupported"
  /** There is no computer to ask, or none may read the task. */
  | "unavailable";

/** One end of a message, and what is known of the chat there. */
export interface CommGraphHeldEnd {
  /**
   * Whether the chat is in the message's other task (`peerEpicId`). `null`
   * where the message does not settle which of its ends is.
   */
  readonly isInOtherTask: boolean | null;
  /** Its card or `unknown`. `null` without a chat there, and until told. */
  readonly chat: StretchChat | null;
}

export interface CommGraphHeldFeed {
  /**
   * What to draw at, `null` being live. It stands on a message of `events`,
   * unless that one was deleted, and is never `COMM_GRAPH_FIRST_POSITION`.
   */
  readonly position: CommGraphTimeCursor | null;
  /**
   * The held messages, oldest sent first. Of a task with two feeds, only the
   * range that both cover: beyond it a message could be missing unseen.
   */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** Whether `events` begins at the task's first message, or older ones exist. */
  readonly older: "end" | "more";
  /** Whether `events` ends at the newest message, or newer ones exist. */
  readonly newer: "end" | "more";
  /**
   * Of a feed that reads the task's whole history, and brings no cards. It
   * reads in arrival order, so it may still be filling a gap in the list. No
   * step waits for a part that nobody is asking for, so both leave it out.
   */
  readonly wholeSnapshot?: {
    readonly isComplete: boolean;
    readonly isWhole: boolean;
  };
  readonly state: CommGraphHeldState;
  /** The list of team environments could not be read. */
  readonly isMissingArms?: boolean;
  /** Whether a position was ever `ready`. Before that nothing here is complete. */
  readonly opened: boolean;
  /** The newest message that arrived while the task was open. */
  readonly lastArrival: CommGraphEvent | null;
  readonly hosts: ReadonlyArray<CommGraphHostState>;
  readonly retry: () => void;
  /** Like `chatOf`, a new function whenever an answer of it changes. */
  readonly endOf: (
    event: CommGraphEvent,
    end: "sender" | "receiver",
  ) => CommGraphHeldEnd;
  /**
   * A chat by the task it is in and its id, or `null` until told. A card's
   * parent is in the card's own task, and often in no message held.
   */
  readonly chatOf: (taskId: string, chatId: string) => StretchChat | null;
}

/**
 * What to ask for to get to the task's first message, whose own place is not
 * known until it is held. It sorts before every message.
 */
export const COMM_GRAPH_FIRST_POSITION: CommGraphTimeCursor = {
  timestamp: 0,
  hostId: "",
  id: 0,
  eventId: "00000000-0000-7000-8000-000000000000",
};
