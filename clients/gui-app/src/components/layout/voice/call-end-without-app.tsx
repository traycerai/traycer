import { useEffect } from "react";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Ends the running call on a screen drawn in place of the whole app, which
 * leaves nothing on screen to end it with.
 */
export function CallEndWithoutApp(): null {
  useEffect(() => {
    useVoiceSessionStore.getState().driver?.end("unreachable");
  }, []);
  return null;
}
