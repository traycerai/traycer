import type { VoicePhase } from "@/stores/voice/voice-session-store";

/** What a running call is doing, in the word its controls show. */
export function callStateWord(phase: VoicePhase, muted: boolean): string {
  if (phase === "connecting") return "Calling…";
  return muted ? "Muted" : "Listening";
}
