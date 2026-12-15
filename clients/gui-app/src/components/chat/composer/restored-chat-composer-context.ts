import { createContext } from "react";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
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

/**
 * A chat opening's own account of its composer, given whether or not its
 * restored editor has bound: the tile and host it opened, and whether the
 * composer it shows takes input now. Not writable while the opening is not
 * live or its private draft writer has not answered, is held, or has lost
 * its lifetime. `null` outside an opening.
 */
export interface ChatOpeningDraftGate {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  readonly writable: boolean;
  /** The opening's write permit, read live when a restore lands. */
  readonly mayWrite: () => boolean;
}

export const ChatOpeningDraftGateContext =
  createContext<ChatOpeningDraftGate | null>(null);
