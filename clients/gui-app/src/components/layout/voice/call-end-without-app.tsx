import { useEffect } from "react";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Ends the running call once the app gives way to a screen drawn in its place,
 * which has nothing to end it with.
 */
export function CallEndWithoutApp(): null {
  useEffect(() => {
    useVoiceSessionStore.getState().driver?.end("unreachable");
  }, []);
  return null;
}
