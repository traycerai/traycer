import { createContext } from "react";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { LiveRestoredComposerSlot } from "./restored-chat-composer";

export interface RestoredComposerOwner {
  readonly binding: BoundRestoredChatDraft;
  readonly draftAddress?: ChatDraftAddress | undefined;
  readonly acceptsLiveSlot: boolean;
  readonly pending: boolean;
  readonly dock: HTMLDivElement | null;
  readonly dockRows: HTMLDivElement | null;
  readonly update: (slot: LiveRestoredComposerSlot) => void;
  readonly clear: (id: symbol) => void;
  readonly refused: boolean;
  readonly settle: (writable: boolean | null) => void;
}

export const RestoredComposerContext =
  createContext<RestoredComposerOwner | null>(null);
