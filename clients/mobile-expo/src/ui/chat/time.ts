import type { Message } from "../../client";
import {
  courierClockLabel,
  courierDayLabel,
} from "../../../../gui-app/src/components/courier/courier-time-label";

function samePeriod(a: number, b: number) {
  return (
    Math.abs(b - a) < 5 * 60_000 &&
    new Date(a).toDateString() === new Date(b).toDateString()
  );
}

// Compare visible rows, so hidden work notes never bridge a pause in Focused.
// In the inverted list, the preceding message has the higher index.
export function timeSeparator(
  newestFirst: readonly Message[],
  index: number,
  now: number,
): string | null {
  const at = newestFirst[index].timestamp;
  if (at == null || !Number.isFinite(at)) return null;
  for (let i = index + 1; i < newestFirst.length; i++) {
    const before = newestFirst[i].timestamp;
    if (before == null || !Number.isFinite(before)) continue;
    if (samePeriod(before, at)) return null;
    break;
  }
  return courierDayLabel(at, now) + " " + courierClockLabel(at);
}

export function joinBubbles(a: Message | undefined, b: Message | undefined) {
  return (
    a?.timestamp != null &&
    b?.timestamp != null &&
    !a.card &&
    !b.card &&
    a.role === b.role &&
    a.author === b.author &&
    samePeriod(a.timestamp, b.timestamp)
  );
}
