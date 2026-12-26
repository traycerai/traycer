/**
 * Cross-tile transcript jumps: "open this chat AND scroll it to this anchor".
 *
 * `ChatScrollToBlockContext` already covers scrolling from INSIDE a mounted
 * chat tile, but a jump from another tile (the communication-graph timeline)
 * has no such context - the target tile may not even be mounted yet when the
 * jump is issued. So the request is parked here and the chat tile picks it up on
 * its next render, whether that is the current one or the first one after
 * `openTile` mounts it.
 *
 * TWO KINDS, kept apart so that neither displaces the other. A jump for a WHOLE
 * CHAT waits under the chat's id and its host, since separate hosts may
 * legitimately expose the same chat id, for whichever tile shows it. A jump for
 * ONE TAB waits under the instance id of the tab's tile on the canvas, whatever
 * the tab reads the chat from: the chat's own computer or a published copy. It
 * ends with the tab.
 *
 * Session-only and deliberately not persisted: a jump is a navigation intent,
 * not reading position (that belongs to the global reading-position service). Requests are
 * CONSUMED - the tile clears the entry once it has acted - so a remount does
 * not replay an old jump, and a repeat jump to the same anchor still fires
 * because `requestId` advances.
 */
import { create } from "zustand";
import type { ChatScrollCardKind } from "@/components/chat/chat-scroll-to-block";

export type ChatTranscriptJumpTarget =
  /** The current end of the transcript. */
  | { readonly kind: "end" }
  /** A tool / sub-agent card inside the transcript. */
  | { readonly kind: "block"; readonly blockId: string }
  /** A delivered message row. */
  | { readonly kind: "message"; readonly messageId: string }
  /**
   * A bot's message to the person, found by search: the send to the person in
   * record `messageId` that the search matched. `snippet` is the hit's text
   * without its clip ellipses and `at` its first match's offset in it. Not a
   * `message` target: one record can hold several sends and be drawn as
   * several rows around a steer, and the record's last row can be one the
   * bots view does not draw.
   */
  | {
      readonly kind: "person-reply";
      readonly messageId: string;
      readonly snippet: string;
      readonly at: number;
    }
  /** A durable event projected as an inline transcript row. */
  | { readonly kind: "event"; readonly eventId: string }
  /**
   * The SENDER-side counterpart of an A2A exchange: the "Sent message" tool
   * card in this chat's own transcript. No captured anchor exists for it (the
   * sender's block id is its harness's tool id and never reaches the host),
   * but the block's `agentMessageSend` enrichment carries the receiver and
   * the verbatim message, and so does the comm-event row - so the tile
   * RESOLVES the anchor at jump time instead of trusting a captured ref.
   * `timestamp` breaks ties when the same text was sent to the same receiver
   * more than once.
   */
  | {
      readonly kind: "sent-message";
      readonly receiverAgentId: string;
      readonly messageText: string;
      readonly timestamp: number;
    }
  /**
   * The SENDER-side card again, named EXACTLY from the receiver's side. The
   * receiver knows its own delivered message id, and the sender's send block
   * carries that id as `agentMessageReceipt.messageId` (stamped by the host
   * at tool completion), so the "Received message" card can point at the
   * one card that produced it with no text or clock heuristic. Misses for a
   * send persisted before receipts existed, and then times out quietly like
   * any absent target.
   */
  | { readonly kind: "receipt"; readonly messageId: string }
  /**
   * The very start of the transcript - where this agent's life began. Used
   * by the communication graph's Created rows: a creation has no message of
   * its own to anchor on, but "the beginning" is a deterministic landing
   * (for an A2A-created child, the first message IS its task). Resolves to
   * the first message once the transcript has one.
   */
  | { readonly kind: "first-message" }
  /**
   * A pending approval in the composer slot (tool, file-edit, or a plan
   * approval that the generic queue hides). Named by the host's `approvalId`,
   * which is not a transcript block id.
   */
  | { readonly kind: "approval"; readonly approvalId: string }
  /**
   * An agent's request to the person (question, permission or secret), named
   * by the request's id, the only name its notification carries. The chat's
   * open requests and its cards' stamps say which block draws it.
   */
  | { readonly kind: "request"; readonly requestId: string };

/** The two ways a bot's chat or thread is drawn. */
export type BotChatView = "conversation" | "detailed";

/**
 * How long a parked cross-tile transcript jump waits for its target row to
 * stream in before it is dropped. Generous enough to cover a cold tile pulling
 * a large transcript, short enough that a stale request cannot fire minutes
 * later and yank the reader somewhere they no longer expect.
 *
 * Also the bound on a chat find index read waiting for its row's ordinal: the
 * same wait on the same host, with the same cost of waiting forever.
 */
export const TRANSCRIPT_JUMP_TTL_MS = 30_000;

export interface ChatTranscriptJumpRequest {
  readonly target: ChatTranscriptJumpTarget;
  readonly requestId: number;
  /**
   * The landing scrolls visibly to the row instead of appearing there, so the
   * reader sees which way they moved: a reply's quote, with the view of the
   * chat it was pressed in, the only one it lands in. Every other jump lands
   * in one frame.
   */
  readonly glide?: BotChatView;
  /**
   * For a press inside the tile on a block its rows do not hold: the card the
   * landing expands. Such a jump gives way to the next navigation in the tile.
   */
  readonly card?: ChatScrollCardKind;
}

/** A tab that shows a chat, and the host it reads the chat from. */
export interface ChatJumpTab {
  readonly hostId: string;
  readonly chatId: string;
  readonly tabInstanceId: string;
}

interface ParkedJumps {
  /** The jumps for whole chats, by {@link chatTranscriptJumpKey}. */
  readonly requestsByChatId: Readonly<
    Record<string, ChatTranscriptJumpRequest | undefined>
  >;
  /** The jumps for one tab each, by the instance id of the tab's tile. */
  readonly requestsByTab: Readonly<
    Record<string, ChatTranscriptJumpRequest | undefined>
  >;
  /**
   * The newest request each tab is done with. It takes none from before, or a
   * whole chat's that still waits would take the reader back.
   */
  readonly doneByTab: Readonly<Record<string, number | undefined>>;
}

interface ChatTranscriptJumpStore extends ParkedJumps {
  readonly requestJump: (
    hostId: string,
    chatId: string,
    target: ChatTranscriptJumpTarget,
  ) => void;
  /**
   * {@link requestJump}, for one tab only: the same chat can be open in two,
   * and only the one the reader is in should move.
   */
  readonly requestTileJump: (
    tabInstanceId: string,
    target: ChatTranscriptJumpTarget,
  ) => void;
  /** {@link requestTileJump}, landed with a visible scroll (`glide`). */
  readonly requestTileGlideJump: (
    tabInstanceId: string,
    pressed: {
      readonly target: ChatTranscriptJumpTarget;
      readonly view: BotChatView;
    },
  ) => void;
  /** {@link requestTileJump} to a block, for a press inside the tile. */
  readonly requestPressedBlock: (
    tabInstanceId: string,
    pressed: { readonly blockId: string; readonly card: ChatScrollCardKind },
  ) => void;
  /**
   * `tab` is done with `requestId`, and with every request before it. A whole
   * chat's earlier one stays for the chat's other tabs, for as long as a tab
   * waits for a jump to land.
   */
  readonly consumeJump: (tab: ChatJumpTab, requestId: number) => void;
  /** Forgets tabs that have closed, and drops what waits for them. */
  readonly dropTabJumps: (tabInstanceIds: ReadonlyArray<string>) => void;
}

export function chatTranscriptJumpKey(hostId: string, chatId: string): string {
  return JSON.stringify([hostId, chatId]);
}

/** The newest request `tab` has yet to make: its own, or its whole chat's. */
export function chatTranscriptJumpForTab(
  parked: ParkedJumps,
  tab: ChatJumpTab,
): ChatTranscriptJumpRequest | undefined {
  const own = parked.requestsByTab[tab.tabInstanceId];
  const shared =
    parked.requestsByChatId[chatTranscriptJumpKey(tab.hostId, tab.chatId)];
  const newestSeen = own?.requestId ?? parked.doneByTab[tab.tabInstanceId] ?? 0;
  return shared !== undefined && shared.requestId > newestSeen ? shared : own;
}

/**
 * Re-exported, not restated: the host builds this same id when it numbers a
 * notification-anchor row's ordinal, so the string lives in the shared row
 * projection and this store consumes it for its jump targets.
 */
export { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";

function withoutKeys<T>(
  parked: Readonly<Record<string, T>>,
  keys: ReadonlyArray<string>,
): Readonly<Record<string, T>> {
  return Object.fromEntries(
    Object.entries(parked).filter(([key]) => !keys.includes(key)),
  );
}

let nextRequestId = 0;

export const useChatTranscriptJumpStore = create<ChatTranscriptJumpStore>(
  (set, get) => {
    const parkForTab = (
      tabInstanceId: string,
      fields: Omit<ChatTranscriptJumpRequest, "requestId">,
    ): void => {
      nextRequestId += 1;
      const request = { ...fields, requestId: nextRequestId };
      set((state) => ({
        requestsByTab: { ...state.requestsByTab, [tabInstanceId]: request },
      }));
    };
    /** Drops a whole chat's request that a tab has gone past. */
    const expire = (key: string, requestId: number): void => {
      setTimeout(() => {
        const { requestsByChatId } = get();
        if (requestsByChatId[key]?.requestId !== requestId) return;
        set({ requestsByChatId: withoutKeys(requestsByChatId, [key]) });
      }, TRANSCRIPT_JUMP_TTL_MS);
    };
    return {
      requestsByChatId: {},
      requestsByTab: {},
      doneByTab: {},
      requestJump: (hostId, chatId, target) => {
        nextRequestId += 1;
        const request = { target, requestId: nextRequestId };
        const key = chatTranscriptJumpKey(hostId, chatId);
        set((state) => ({
          requestsByChatId: { ...state.requestsByChatId, [key]: request },
        }));
      },
      requestTileJump: (tabInstanceId, target) => {
        parkForTab(tabInstanceId, { target });
      },
      requestTileGlideJump: (tabInstanceId, pressed) => {
        parkForTab(tabInstanceId, {
          target: pressed.target,
          glide: pressed.view,
        });
      },
      requestPressedBlock: (tabInstanceId, pressed) => {
        parkForTab(tabInstanceId, {
          target: { kind: "block", blockId: pressed.blockId },
          card: pressed.card,
        });
      },
      consumeJump: ({ hostId, chatId, tabInstanceId }, requestId) => {
        const { doneByTab, requestsByChatId, requestsByTab } = get();
        const doneBefore = doneByTab[tabInstanceId] ?? 0;
        // A newer jump, issued while the tab was busy with this one, survives.
        const own = requestsByTab[tabInstanceId];
        const isOwnDone = own !== undefined && own.requestId <= requestId;
        const key = chatTranscriptJumpKey(hostId, chatId);
        const shared = requestsByChatId[key];
        const isSharedDone = shared?.requestId === requestId;
        set({
          doneByTab: {
            ...doneByTab,
            [tabInstanceId]: Math.max(doneBefore, requestId),
          },
          requestsByTab: isOwnDone
            ? withoutKeys(requestsByTab, [tabInstanceId])
            : requestsByTab,
          requestsByChatId: isSharedDone
            ? withoutKeys(requestsByChatId, [key])
            : requestsByChatId,
        });
        if (
          shared !== undefined &&
          shared.requestId < requestId &&
          shared.requestId > doneBefore
        ) {
          expire(key, shared.requestId);
        }
      },
      dropTabJumps: (tabInstanceIds) => {
        const { doneByTab, requestsByTab } = get();
        const isHeld = (id: string): boolean =>
          Object.hasOwn(doneByTab, id) || Object.hasOwn(requestsByTab, id);
        if (!tabInstanceIds.some(isHeld)) return;
        set({
          doneByTab: withoutKeys(doneByTab, tabInstanceIds),
          requestsByTab: withoutKeys(requestsByTab, tabInstanceIds),
        });
      },
    };
  },
);
