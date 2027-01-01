import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsCallFailure,
  type AnalyticsCallSurface,
} from "@/lib/analytics";
import {
  keepCallLength,
  reportSavedCalls,
  type CallLengthKeeper,
} from "@/lib/voice/saved-call-length";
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
  /**
   * The page is going away. An app that quits is gone before a report can
   * leave it, so a live call's length is saved for the next start instead.
   */
  readonly leaving: () => void;
}

interface LiveCall {
  /** A `performance.now()`: the clock can be set during a call. */
  readonly connectedAt: number;
  /** `null` when no report goes out, so there is no length to keep. */
  readonly length: CallLengthKeeper | null;
}

/**
 * Reports the calls that were live when the app last went away. One of a
 * person who has signed out since is dropped: it would be reported as the
 * next person's.
 */
export function reportClosedCalls(): void {
  const analytics = Analytics.getInstance();
  reportSavedCalls(({ seconds, at, reporter }) => {
    if (reporter !== analytics.reporter()) return;
    analytics.trackAt(
      AnalyticsEvent.CallEnded,
      { reason: "app-closed", duration_seconds: seconds },
      new Date(at),
    );
  });
}

export function createCallAnalytics(): CallAnalytics {
  let call: { live: LiveCall | null } | null = null;
  const secondsSince = (connectedAt: number): number =>
    Math.round((performance.now() - connectedAt) / 1_000);
  const failed = (reason: AnalyticsCallFailure): void => {
    if (call === null) return;
    call = null;
    Analytics.getInstance().trackNow(AnalyticsEvent.CallFailed, { reason });
  };
  return {
    started: (surface) => {
      call = { live: null };
      Analytics.getInstance().track(AnalyticsEvent.CallStarted, { surface });
    },
    live: () => {
      if (call === null || call.live !== null) return;
      const connectedAt = performance.now();
      const reporter = Analytics.getInstance().reporter();
      call.live = {
        connectedAt,
        length:
          reporter === null
            ? null
            : keepCallLength(reporter, () => secondsSince(connectedAt)),
      };
      Analytics.getInstance().track(AnalyticsEvent.CallConnected, null);
    },
    failed,
    ended: (reason) => {
      const live = call?.live ?? null;
      if (live === null) {
        failed("cancelled");
        return;
      }
      call = null;
      live.length?.discard();
      Analytics.getInstance().trackNow(AnalyticsEvent.CallEnded, {
        reason,
        duration_seconds: secondsSince(live.connectedAt),
      });
    },
    leaving: () => {
      if (call?.live?.length?.leave() === true) call = null;
    },
  };
}
