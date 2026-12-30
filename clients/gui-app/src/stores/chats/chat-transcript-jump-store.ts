/** Session-only navigation to a transcript anchor in one canvas occurrence. */
import { create } from "zustand";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatScrollCardKind } from "@/components/chat/chat-scroll-to-block";

export type ChatTranscriptJumpTarget =
  /** The current end of the transcript. */
  | { readonly kind: "end" }
  /** A tool / sub-agent card inside the transcript. */
  | {
      readonly kind: "block";
      readonly blockId: string;
      readonly messageId?: string;
    }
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

/** Takes a jump back, for good. */
export type TakeBackJump = () => void;

interface ChatTranscriptJump {
  readonly tileInstanceId: string;
  readonly chatId: string;
  readonly publicId: string | null;
  readonly target: ChatTranscriptJumpTarget;
  readonly glide?: BotChatView;
  readonly card?: ChatScrollCardKind;
}

export interface ChatTranscriptJumpRequest extends ChatTranscriptJump {
  readonly requestId: number;
  readonly signal: AbortSignal;
  /** Aborted only when the jump is taken back. `signal` is aborted by its
   *  landing too, before the landing has centred its card. */
  readonly takenBack: AbortSignal;
  readonly hold: (
    holdOrdinal: (ordinal: number) => () => void,
    ordinal: number | null,
  ) => void;
}

interface ChatTranscriptJumpStore {
  readonly requestsByTileId: Readonly<
    Record<string, ChatTranscriptJumpRequest | undefined>
  >;
  readonly requestJump: (jump: ChatTranscriptJump) => TakeBackJump;
  readonly finishJump: (
    tileInstanceId: string,
    requestId: number | null,
  ) => void;
}

/** Same event anchor the host uses when it numbers the row. */
export { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";

export const TRANSCRIPT_JUMP_TTL_MS = 30_000;

let nextRequestId = 0;

export const useChatTranscriptJumpStore = create<ChatTranscriptJumpStore>(
  (set, get) => {
    const finishJump = (
      tileInstanceId: string,
      requestId: number | null,
    ): void => {
      const current = get().requestsByTileId[tileInstanceId];
      if (
        current === undefined ||
        (requestId !== null && current.requestId !== requestId)
      ) {
        return;
      }
      const requests = { ...get().requestsByTileId };
      delete requests[tileInstanceId];
      set({ requestsByTileId: requests });
    };

    return {
      requestsByTileId: {},
      requestJump: (jump) => {
        const controller = new AbortController();
        const takeBack = new AbortController();
        let release: (() => void) | undefined;
        let heldWith: ((ordinal: number) => () => void) | undefined;
        let heldOrdinal: number | null = null;
        const request: ChatTranscriptJumpRequest = {
          ...jump,
          requestId: ++nextRequestId,
          signal: controller.signal,
          takenBack: takeBack.signal,
          hold: (holdOrdinal, ordinal) => {
            if (
              controller.signal.aborted ||
              (holdOrdinal === heldWith && ordinal === heldOrdinal)
            )
              return;
            release?.();
            heldWith = holdOrdinal;
            heldOrdinal = ordinal;
            release = ordinal === null ? undefined : holdOrdinal(ordinal);
          },
        };
        const deadline = setTimeout(
          () => finishJump(jump.tileInstanceId, request.requestId),
          TRANSCRIPT_JUMP_TTL_MS,
        );
        const stopCanvas = useEpicCanvasStore.subscribe((state, before) => {
          if (
            state.canvasByTabId === before.canvasByTabId &&
            state.openTabOrder === before.openTabOrder
          )
            return;
          const isOpen = state.openTabOrder.some(
            (tabId) =>
              state.canvasByTabId[tabId]?.tilesByInstanceId[
                jump.tileInstanceId
              ] !== undefined,
          );
          if (!isOpen) finishJump(jump.tileInstanceId, request.requestId);
        });
        const stopAuth = useAuthStore.subscribe((state, before) => {
          if (state.profile?.userId !== before.profile?.userId) {
            finishJump(jump.tileInstanceId, request.requestId);
          }
        });
        const stop = useChatTranscriptJumpStore.subscribe(
          ({ requestsByTileId }) => {
            if (requestsByTileId[jump.tileInstanceId] === request) return;
            stop();
            stopCanvas();
            stopAuth();
            clearTimeout(deadline);
            controller.abort();
            release?.();
          },
        );
        set(({ requestsByTileId }) => ({
          requestsByTileId: {
            ...requestsByTileId,
            [jump.tileInstanceId]: request,
          },
        }));
        return () => {
          takeBack.abort();
          finishJump(jump.tileInstanceId, request.requestId);
        };
      },
      finishJump,
    };
  },
);
