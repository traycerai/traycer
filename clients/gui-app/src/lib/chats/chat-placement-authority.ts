import type { ChatOpenAddress } from "./chat-open-expectations";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import type { CanvasTiles } from "@/stores/epics/canvas/store";

export type PlacedChat = Extract<
  TilePlacement,
  { kind: "created" | "focused-existing" }
>;

/** Lives only on the by-reference command, never on a tile ref or snapshot. */
export interface ChatPlacementAuthority {
  readonly address: ChatOpenAddress;
  readonly token: string | null;
  readonly focusOnly?: boolean;
  readonly deferredFiling?: DeferredChatFiling;
  readonly isCurrent: () => boolean;
  readonly allows: (
    canvas: CanvasTiles,
    tabId: string,
    placement: PlacedChat,
  ) => boolean;
}

/** Held only by one command until its guarded create can seat the token. */
export interface DeferredChatFiling {
  readonly token: string;
  readonly seat: (state: CanvasTiles) => ChatFilingPublication | null;
  readonly wasSeated: () => boolean;
}

export interface ChatFilingPublication {
  readonly isCurrent: () => boolean;
  readonly announce: () => void;
  readonly rollback: () => void;
}

/** The instance reported by the reducer for this specific candidate write. */
export interface ChatPlacementReceipt {
  readonly address: ChatOpenAddress;
  readonly token: string;
  readonly instanceId: string;
  readonly isCurrent: () => boolean;
  readonly filing?: ChatFilingPublication;
}
