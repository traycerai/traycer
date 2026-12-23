import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";

/**
 * Ticks once per second while its row is mounted AND its tile body is on
 * screen (`useTileBodyVisible`), so a caller can show a constantly updating
 * elapsed counter (the run indicator, a streaming tool/command's heartbeat,
 * …). A running chat kept mounted in a hidden or unselected tab is read by
 * nobody, so it does not tick; shown again, it reads at most one second
 * behind, as a ticking counter does (see `useNowMs`). Anchored on `startMs` (a
 * wall-clock epoch ms, typically the block/turn start). Returns whole seconds,
 * clamped at 0 so a small clock skew never shows a negative count.
 */
export function useElapsedSeconds(
  startMs: number,
  pausedDurationMs: number,
  pausedSinceMs: number | null,
): number {
  const bodyVisible = useTileBodyVisible();
  const nowMs = useNowMs(1000, bodyVisible);
  const activePausedMs =
    pausedSinceMs === null ? 0 : Math.max(0, nowMs - pausedSinceMs);
  return Math.max(
    0,
    Math.floor((nowMs - startMs - pausedDurationMs - activePausedMs) / 1000),
  );
}
