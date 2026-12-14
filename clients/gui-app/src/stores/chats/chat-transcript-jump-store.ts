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
import { telemetryEnabled } from "@/lib/perf/perf-telemetry";
import {
  noteParkedTranscriptJump,
  withTaskInput,
  type ChatAnchor,
} from "@/lib/perf/task-open";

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
  | { readonly kind: "approval"; readonly approvalId: string };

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
}

interface ChatTranscriptJumpStore {
  readonly requestsByChatId: Readonly<
    Record<string, ChatTranscriptJumpRequest | undefined>
  >;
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

let nextRequestId = 0;

export const useChatTranscriptJumpStore = create<ChatTranscriptJumpStore>(
  (set) => {
    const park = (
      hostId: string,
      chatId: string,
      tileInstanceId: string | null,
      target: ChatTranscriptJumpTarget,
    ): void => {
      nextRequestId += 1;
      const request: ChatTranscriptJumpRequest = {
        target,
        requestId: nextRequestId,
        tileInstanceId,
      };
      const key = chatTranscriptJumpKey(hostId, chatId);
      noteParkedTranscriptJump(hostId, chatId, request.requestId);
      set((state) => ({
        requestsByChatId: { ...state.requestsByChatId, [key]: request },
      }));
    };
    return {
      requestsByChatId: {},
      requestJump: (hostId, chatId, target) => {
        park(hostId, chatId, null, target);
      },
      requestTileJump: (hostId, chatId, tileInstanceId, target) => {
        park(hostId, chatId, tileInstanceId, target);
      },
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
            requestsByChatId: Object.fromEntries(
              Object.entries(state.requestsByChatId).filter(
                ([id]) => id !== key,
              ),
            ),
          };
        }),
    };
  },
);

// Start measuring the open before placement. The store binds the actual
// parked request, even when the resolved row is still cold.
export function openWithTranscriptJump(
  destination: { hostId: string; chatId: string; tileId: string | undefined },
  target: ChatTranscriptJumpTarget,
  open: () => void,
): void {
  const { hostId, chatId, tileId } = destination;
  const openAndPark = (): void => {
    open();
    useChatTranscriptJumpStore.getState().requestJump(hostId, chatId, target);
  };
  if (!telemetryEnabled()) return openAndPark();
  const anchor: ChatAnchor =
    target.kind === "end"
      ? { kind: "end" }
      : { kind: "jump", chatId, hostId, requestId: null };
  withTaskInput(
    "selection",
    { id: tileId ?? chatId, hostId },
    anchor,
    openAndPark,
  );
}
