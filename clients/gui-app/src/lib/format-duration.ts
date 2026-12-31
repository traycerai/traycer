import { formatClockDuration } from "@traycer/protocol/host/agent/gui/activity-summary";

// Shared with the host, which spells a bot turn's receipt with it.
export { formatClockDuration };

/** A whole-second count as a stopwatch reads it: `0:08`, `3:50`, `1:02:05`. */
export function formatStopwatch(totalSeconds: number): string {
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}:${seconds}`;
  const minutes = String(totalMinutes % 60).padStart(2, "0");
  return `${Math.floor(totalMinutes / 60)}:${minutes}:${seconds}`;
}

/**
 * Format an elapsed duration for the "Worked for Nm Xs" footer and the
 * background card's "No reply · Ns" line.
 *
 * Use the shared clock formatter for whole seconds, distinct from the
 * dictation stopwatch. Subsecond turns, negative durations from clock
 * skew and non-finite values display "<1s" to avoid a misleading zero.
 */
export function formatWorkedFor(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return "<1s";
  return formatClockDuration(Math.floor(ms / 1000));
}
