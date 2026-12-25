import { useEffect } from "react";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Ends the running call once no computer is left to hold it. The screen the
 * app gives way to then has nothing to end it with.
 */
export function CallEndWithoutHost(): null {
  useEffect(() => {
    useVoiceSessionStore.getState().driver?.end("unreachable");
  }, []);
  return null;
}
