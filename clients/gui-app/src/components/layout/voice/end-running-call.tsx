import { useEffect } from "react";
import {
  useVoiceSessionStore,
  type VoiceEndReason,
} from "@/stores/voice/voice-session-store";

/**
 * Ends the running call where the app gives way to a screen that has nothing
 * to end it with, or no computer is left to hold it.
 */
export function EndRunningCall(props: {
  readonly reason: Extract<VoiceEndReason, "ended" | "unreachable">;
}): null {
  const { reason } = props;
  useEffect(() => {
    useVoiceSessionStore.getState().driver?.end(reason);
  }, [reason]);
  return null;
}
