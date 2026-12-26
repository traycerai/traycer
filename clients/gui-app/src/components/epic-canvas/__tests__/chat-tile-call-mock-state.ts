/** What the stubs of `chat-tile-call-stubs.ts` read and record. */
import type { VoiceDictationState } from "@/hooks/composer/use-voice-dictation";

export const layout = { phone: false, keyboardUp: false };

/** The box's recorder: `set` is what a hotkey or a press would change. */
export const recorder = {
  set: (_state: VoiceDictationState): void => undefined,
};
