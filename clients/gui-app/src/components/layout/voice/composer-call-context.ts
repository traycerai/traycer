import { createContext } from "react";
import type { CallTarget } from "@/stores/voice/voice-session-store";

/**
 * The chat a message box's Call would be with, or `null` in a box that has no
 * chat to call into: a new task's, a draft's, or one still waiting for its
 * chat to load.
 */
export const ComposerCallContext = createContext<CallTarget | null>(null);

/** A new bot’s box reserves room for Call and the phone’s Stop before either can act. */
export const OpeningBotBoxContext = createContext<"draft" | CallTarget | null>(
  null,
);
