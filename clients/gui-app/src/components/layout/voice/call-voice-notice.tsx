import type { ReactNode } from "react";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Says that the call in progress may change voice, when nothing keeps it the
 * same. Drawn beside the call's controls while it connects or runs.
 */
export function CallVoiceNotice(): ReactNode {
  const mayChange = useVoiceSessionStore(
    (s) => (s.phase === "connecting" || s.phase === "live") && s.voiceMayChange,
  );
  if (!mayChange) return null;
  return (
    <p
      role="status"
      data-testid="call-voice-notice"
      className="px-1 text-ui-xs text-muted-foreground"
    >
      This connection uses the default voice; it may change when reconnecting.
    </p>
  );
}
