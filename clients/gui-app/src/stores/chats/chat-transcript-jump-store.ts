/** Session-only navigation to a transcript anchor in one canvas occurrence. */
import { create } from "zustand";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatScrollCardKind } from "@/components/chat/chat-scroll-to-block";

export type ChatTranscriptJumpTarget =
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
   * Search gives the snippet without clip ellipses and the first match's
   * offset within it. A record can contain several sends or split around
   * a steer, and the bots view may omit its last row. The message id alone
   * cannot identify the matching send to the person.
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
   * The sender's harness block id never reaches the host. At jump time,
   * match the Sent message card's agentMessageSend against the event by
   * receiver and verbatim text. Timestamp breaks ties for repeated sends.
   */
  | {
      readonly kind: "sent-message";
      readonly receiverAgentId: string;
      readonly messageText: string;
      readonly timestamp: number;
    }
  /**
   * The host stamps agentMessageReceipt.messageId on tool completion so
   * the receiver can name the exact sender card. Older sends without a
   * receipt time out quietly.
   */
  | { readonly kind: "receipt"; readonly messageId: string }
  /**
   * A Created event has no message anchor. Land on the first message
   * once available, which is the task for an A2A-created child.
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
