import { createContext } from "react";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { LiveRestoredComposerSlot } from "./restored-chat-composer";

export interface RestoredComposerOwner {
  readonly binding: BoundRestoredChatDraft;
  readonly acceptsLiveSlot: boolean;
  readonly pending: boolean;
  readonly dock: HTMLDivElement | null;
  readonly dockRows: HTMLDivElement | null;
  readonly update: (slot: LiveRestoredComposerSlot) => void;
  readonly clear: (id: symbol) => void;
  readonly refused: boolean;
  readonly settle: (writable: boolean) => void;
  /**
   * The live chat's lower rows are drawn in the dock. A message box among
   * them has registered (`update`) earlier in the same commit.
   */
  readonly lowerRowsDrawn: () => void;
}

export const RestoredComposerContext =
  createContext<RestoredComposerOwner | null>(null);
