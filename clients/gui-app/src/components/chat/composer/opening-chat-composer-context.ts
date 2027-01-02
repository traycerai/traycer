import { createContext } from "react";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import type { LiveOpeningComposerSlot } from "./opening-chat-composer";

export interface OpeningBinding {
  readonly tile: StartupChatTile;
  readonly hostId: string;
  /** The chat is one the person returns to, not one they just started. */
  readonly returning: boolean;
}

export interface OpeningComposerOwner {
  readonly binding: OpeningBinding;
  readonly acceptsLiveSlot: boolean;
  /** The box from before the live chat still stands. Once ended, it is gone. */
  readonly earlyBox: boolean;
  readonly dock: HTMLDivElement | null;
  readonly dockRows: HTMLDivElement | null;
  readonly update: (slot: LiveOpeningComposerSlot) => void;
  readonly clear: (id: symbol) => void;
  /**
   * The live chat's lower rows are drawn in the dock. A message box among
   * them has registered (`update`) earlier in the same commit.
   */
  readonly lowerRowsDrawn: () => void;
}

export const OpeningComposerContext =
  createContext<OpeningComposerOwner | null>(null);
