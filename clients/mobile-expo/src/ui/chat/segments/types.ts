import type { ComponentRef, ComponentType } from "react";
import type { View } from "react-native";
import type { ChatActivityTimelineItem } from "@/components/chat/chat-activity-groups";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import type {
  Chat,
  ChatAttachment,
  ComputerClient,
  Thread,
} from "../../../client";
import type { TurnBackground } from "./work/background";

/**
 * What a row knows about the turn it belongs to. The same object is passed
 * again until one of its fields changes, so it is safe as a memo prop. A
 * streaming token never changes it.
 */
export interface TurnInfo {
  /** `ChatMessage.id` of the turn's row. */
  readonly rowId: string;
  readonly turnId: string | null;
  /** Persisted message id: the target for forks, edits and reactions. */
  readonly messageId: string | null;
  readonly harnessId: string | null;
  readonly startedAt: number;
  readonly completedAt: number | null;
  readonly running: boolean;
  readonly manualRungAnchorId: string | null;
  readonly routingSettledNoticeId: string | null;
  readonly background: TurnBackground | null;
}

export type SegmentItem = Extract<
  ChatActivityTimelineItem,
  { kind: "segment" }
>;

/**
 * Props of every renderer the list mounts. `item` keeps its identity while
 * its content is unchanged. Wrap the renderer in `memo` without a custom
 * comparator and read everything else from `useTranscript()`.
 */
export interface ItemProps<Item> {
  readonly item: Item;
  readonly turn: TurnInfo;
}

export type ItemRenderer<Item> = ComponentType<ItemProps<Item>>;
export type SegmentRenderer = ComponentType<{
  readonly segment: MessageSegment;
  readonly turn: TurnInfo;
}>;
export type MessageRenderer = ComponentType<{ readonly message: ChatMessage }>;

/** What a long press opened the actions for. */
export interface HeldMessage {
  readonly message: ChatMessage;
  /** The one reply of a turn that was held; `null` for a person's message. */
  readonly segment: MessageSegment | null;
  readonly author: string;
  readonly text: string;
  readonly at: number | null;
  /** The target a reaction names; `null` where none can be sent. */
  readonly reactTo: {
    readonly messageId: string;
    readonly blockId: string;
  } | null;
  readonly pageY: number;
}

/** What a reply quotes. `mine` is the reader's own message. */
export interface ReplyTarget {
  readonly author: string;
  readonly text: string;
  readonly messageId: string | null;
  readonly blockId: string | null;
  readonly mine: boolean;
}

/**
 * Everything a renderer may ask of the chat around it. One object for as long
 * as the chat is open, so reading it never re-renders a row.
 */
export interface TranscriptServices {
  readonly computer: ComputerClient;
  readonly taskId: string;
  readonly chat: Chat;
  /** The live thread, or `null` while the chat is connecting. */
  readonly thread: () => Thread | null;
  readonly openArtifact: (artifactId: string) => void;
  readonly openChat: (chatId: string) => void;
  /** The messages this chat and another sent each other, at one of them. */
  readonly openConversation: (
    peerChatId: string,
    messageId: string | null,
  ) => void;
  readonly openFile: (path: string, line: number | null) => void;
  /** Shows these pictures full screen, starting at one of them. */
  readonly openImage: (
    images: readonly ChatAttachment[],
    index: number,
  ) => void;
  /** Handles http links, file links and Traycer mentions. */
  readonly openLink: (href: string) => void;
  /** Sends a next step. `false` when the chat cannot take one now. */
  readonly sendStep: (prompt: string) => boolean;
  /** Quotes this in the message field. Does nothing without `canAct`. */
  readonly reply: (target: ReplyTarget) => void;
  readonly hold: (held: HeldMessage) => void;
  readonly scrollToRow: (rowId: string) => void;
  /** Loads the place a quote, a link or a search hit names, and goes there. */
  readonly goTo: (target: ChatTranscriptJumpTarget) => void;
  /**
   * Call in the press handler, right before a row opens or closes. The list
   * then keeps the row's top edge where the finger is. Any other height
   * change needs no call: rows are measured natively.
   */
  readonly holdPlace: () => void;
  /**
   * Scrolls just far enough to show this part of a row, once the list has
   * finished going somewhere. Does nothing when it is in view.
   */
  readonly revealPart: (part: ComponentRef<typeof View>) => void;
  /** Whose published copy this transcript is; `null` for a chat itself. */
  readonly published: CloudChatIdentity | null;
}

/** The parts of the chat that change while it is open. */
export interface TranscriptState {
  readonly focused: boolean;
  /** This person may answer, approve, react and send here right now. */
  readonly canAct: boolean;
  readonly working: boolean;
}
