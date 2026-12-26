/**
 * Cross-tile transcript jumps: "open this chat AND scroll it to this anchor".
 *
 * `ChatScrollToBlockContext` already covers scrolling from INSIDE a mounted
 * chat tile, but a jump from another tile (the communication-graph timeline)
 * has no such context - the target tile may not even be mounted yet when the
 * jump is issued. So the request is parked here by chat id and the chat tile
 * picks it up on its next render, whether that is the current one or the first
 * one after `openTile` mounts it. Host identity is part of the key:
 * separate hosts may legitimately expose the same chat id.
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

export interface ChatTranscriptJumpRequest {
  readonly target: ChatTranscriptJumpTarget;
  readonly requestId: number;
  /**
   * The one tile of the chat this jump is for, or `null` for every tile of it.
   * A jump from another surface names the chat; find inside a tile names the
   * tile, because the same chat can be open in two and only the one the
   * reader is searching should move.
   */
  readonly tileInstanceId: string | null;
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

/** One tile that shows a chat, under the host it reads its jumps for. */
export interface ChatJumpTile {
  readonly hostId: string;
  readonly chatId: string;
  readonly tileInstanceId: string;
}

type ParkedRequests = Readonly<
  Record<string, ChatTranscriptJumpRequest | undefined>
>;

interface ChatTranscriptJumpStore {
  readonly requestsByChatId: ParkedRequests;
  readonly requestJump: (
    hostId: string,
    chatId: string,
    target: ChatTranscriptJumpTarget,
  ) => void;
  /** {@link requestJump}, for one tile of the chat only. */
  readonly requestTileJump: (
    hostId: string,
    chatId: string,
    tileInstanceId: string,
    target: ChatTranscriptJumpTarget,
  ) => void;
  /** {@link requestTileJump}, landed with a visible scroll (`glide`). */
  readonly requestTileGlideJump: (
    hostId: string,
    chatId: string,
    tileInstanceId: string,
    pressed: {
      readonly target: ChatTranscriptJumpTarget;
      readonly view: BotChatView;
    },
  ) => void;
  /** {@link requestTileJump} to a block, for a press inside the tile. */
  readonly requestPressedBlock: (
    hostId: string,
    chatId: string,
    tileInstanceId: string,
    pressed: { readonly blockId: string; readonly card: ChatScrollCardKind },
  ) => void;
  /**
   * Hands the request parked for one tile, and for it alone, to the tile that
   * shows the chat in its place. A newer one already waiting there stays.
   */
  readonly moveTileJump: (from: ChatJumpTile, to: ChatJumpTile) => void;
  readonly consumeJump: (
    hostId: string,
    chatId: string,
    requestId: number,
  ) => void;
}

export function chatTranscriptJumpKey(hostId: string, chatId: string): string {
  return JSON.stringify([hostId, chatId]);
}

/** The parked request as the tile `tileInstanceId` sees it. */
export function chatTranscriptJumpForTile(
  request: ChatTranscriptJumpRequest | undefined,
  tileInstanceId: string,
): ChatTranscriptJumpRequest | undefined {
  if (request === undefined) return undefined;
  if (request.tileInstanceId === null) return request;
  return request.tileInstanceId === tileInstanceId ? request : undefined;
}

/**
 * Re-exported, not restated: the host builds this same id when it numbers a
 * notification-anchor row's ordinal, so the string lives in the shared row
 * projection and this store consumes it for its jump targets.
 */
export { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";

function withoutRequest(parked: ParkedRequests, key: string): ParkedRequests {
  return Object.fromEntries(
    Object.entries(parked).filter(([id]) => id !== key),
  );
}

let nextRequestId = 0;

export const useChatTranscriptJumpStore = create<ChatTranscriptJumpStore>(
  (set) => {
    const park = (
      hostId: string,
      chatId: string,
      fields: Omit<ChatTranscriptJumpRequest, "requestId">,
    ): void => {
      nextRequestId += 1;
      const request: ChatTranscriptJumpRequest = {
        ...fields,
        requestId: nextRequestId,
      };
      const key = chatTranscriptJumpKey(hostId, chatId);
      set((state) => ({
        requestsByChatId: { ...state.requestsByChatId, [key]: request },
      }));
    };
    return {
      requestsByChatId: {},
      requestJump: (hostId, chatId, target) => {
        park(hostId, chatId, { target, tileInstanceId: null });
      },
      requestTileJump: (hostId, chatId, tileInstanceId, target) => {
        park(hostId, chatId, { target, tileInstanceId });
      },
      requestTileGlideJump: (hostId, chatId, tileInstanceId, pressed) => {
        park(hostId, chatId, {
          target: pressed.target,
          tileInstanceId,
          glide: pressed.view,
        });
      },
      requestPressedBlock: (hostId, chatId, tileInstanceId, pressed) => {
        park(hostId, chatId, {
          target: { kind: "block", blockId: pressed.blockId },
          tileInstanceId,
          card: pressed.card,
        });
      },
      moveTileJump: (from, to) =>
        set((state) => {
          const key = chatTranscriptJumpKey(from.hostId, from.chatId);
          const current = state.requestsByChatId[key];
          if (
            current === undefined ||
            current.tileInstanceId !== from.tileInstanceId
          ) {
            return state;
          }
          const others = withoutRequest(state.requestsByChatId, key);
          const nextKey = chatTranscriptJumpKey(to.hostId, to.chatId);
          const waiting = others[nextKey];
          if (waiting !== undefined && waiting.requestId > current.requestId) {
            return { requestsByChatId: others };
          }
          return {
            requestsByChatId: {
              ...others,
              [nextKey]: { ...current, tileInstanceId: to.tileInstanceId },
            },
          };
        }),
      consumeJump: (hostId, chatId, requestId) =>
        set((state) => {
          const key = chatTranscriptJumpKey(hostId, chatId);
          const current = state.requestsByChatId[key];
          // Only the exact request that was handled is cleared: a newer jump
          // issued while the tile was mounting must survive.
          if (current === undefined || current.requestId !== requestId) {
            return state;
          }
          return {
            requestsByChatId: withoutRequest(state.requestsByChatId, key),
          };
        }),
    };
  },
);
