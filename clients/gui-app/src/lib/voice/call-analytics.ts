import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsCallFailure,
  type AnalyticsCallSurface,
} from "@/lib/analytics";
import type { VoiceEndReason } from "@/stores/voice/voice-session-store";

/**
 * Reports each call once from press to end: `call_started`, then either
 * `call_failed`, or `call_connected` and `call_ended` with its length. A
 * session replaced under the same call reports nothing. Only the length and
 * how it went are sent, never who the call was with or what was said.
 */
export interface CallAnalytics {
  readonly started: (surface: AnalyticsCallSurface) => void;
  readonly live: () => void;
  readonly failed: (reason: AnalyticsCallFailure) => void;
  /** A call that ends before it was live was cancelled. */
  readonly ended: (reason: VoiceEndReason) => void;
}

export function createCallAnalytics(): CallAnalytics {
  let call: { connectedAt: number | null } | null = null;
  const failed = (reason: AnalyticsCallFailure): void => {
    if (call === null) return;
    call = null;
    Analytics.getInstance().trackNow(AnalyticsEvent.CallFailed, { reason });
  };
  return {
    started: (surface) => {
      call = { connectedAt: null };
      Analytics.getInstance().track(AnalyticsEvent.CallStarted, { surface });
    },
    live: () => {
      if (call === null || call.connectedAt !== null) return;
      call.connectedAt = Date.now();
      Analytics.getInstance().track(AnalyticsEvent.CallConnected, null);
    },
    failed,
    ended: (reason) => {
      const connectedAt = call?.connectedAt ?? null;
      if (connectedAt === null) {
        failed("cancelled");
        return;
      }
      call = null;
      Analytics.getInstance().trackNow(AnalyticsEvent.CallEnded, {
        reason,
        // The clock can be set back during a call.
        duration_seconds: Math.max(
          0,
          Math.round((Date.now() - connectedAt) / 1_000),
        ),
      });
    },
  };
}
