import { createContext } from "react";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { LiveRestoredComposerSlot } from "./restored-chat-composer";

export interface RestoredComposerOwner {
  readonly binding: BoundRestoredChatDraft;
  readonly place: (slot: HTMLElement) => () => void;
  readonly setFallback: (slot: HTMLDivElement | null) => void;
  readonly update: (slot: LiveRestoredComposerSlot) => void;
  readonly refused: boolean;
  readonly settle: (writable: boolean) => void;
}

export const RestoredComposerContext =
  createContext<RestoredComposerOwner | null>(null);
