import { createContext } from "react";
import type { CallTarget } from "@/stores/voice/voice-session-store";

/**
 * The chat a message box's Call would be with, once the chat is open.
 */
export const ComposerCallContext = createContext<CallTarget | null>(null);

/** Call from the new task box creates its chat first. */
export const LandingComposerCallContext = createContext<{
  readonly draftId: string;
  readonly enabled: boolean;
  readonly press: () => void;
} | null>(null);

/** A new bot’s box reserves room for Call and the phone’s Stop before either can act. */
export const OpeningBotBoxContext = createContext<"draft" | CallTarget | null>(
  null,
);
