import type { ReactNode } from "react";
import { SWIPE_NAV_EXCLUDE_PROPS } from "@/components/layout/shell/screen-snapshot";
import { callVoiceLabel } from "@/lib/voice/call-voice";
import {
  useVoiceSessionStore,
  type CallVoiceNotice as Notice,
} from "@/stores/voice/voice-session-store";

/**
 * Says what the person did not ask for about the voice of the call in
 * progress. Drawn beside the call's controls while it connects or runs.
 */
export function CallVoiceNotice(): ReactNode {
  const notice = useVoiceSessionStore((s) =>
    s.phase === "connecting" || s.phase === "live" ? s.voiceNotice : null,
  );
  if (notice === null) return null;
  return (
    <p
      role="status"
      data-testid="call-voice-notice"
      {...SWIPE_NAV_EXCLUDE_PROPS}
      className="px-1 text-ui-xs text-muted-foreground"
    >
      {noticeLine(notice)}
    </p>
  );
}

function noticeLine(notice: Notice): string {
  switch (notice.kind) {
    case "replaced":
      return `${callVoiceLabel(notice.chosen)} isn't available now. This call uses ${callVoiceLabel(notice.voice)}.`;
    case "may-change":
      return "This connection uses the default voice; it may change when reconnecting.";
  }
}
