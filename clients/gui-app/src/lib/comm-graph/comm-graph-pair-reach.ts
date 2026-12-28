/**
 * How far back the messages of one pair were read, in each feed that a list of
 * them is made from.
 *
 * Every feed is read back at its own pace. The list reaches only as far as the
 * feed that has come the least far: from before that place, one of its messages
 * could be missing between those of the others, and nothing would show it. So it
 * is that feed which is read next, and what the others brought from before that
 * place waits until the list gets there.
 */
import {
  compareStretchPlaces,
  type StretchPlace,
} from "@/lib/comm-graph/held-stretch";

/** How far back one feed was read, from the newest message on. */
export interface PairReach {
  /** Where its next older page starts, `null` once its first message is in. */
  readonly before: StretchPlace | null;
}

type OpenReach<Reach extends PairReach> = Reach & {
  readonly before: StretchPlace;
};

/** The one the list ends at, `null` once each has its first message. */
export function pairReachHolding<Reach extends PairReach>(
  reaches: Iterable<Reach>,
): OpenReach<Reach> | null {
  let holding: OpenReach<Reach> | null = null;
  for (const reach of reaches) {
    if (!isOpen(reach)) continue;
    if (
      holding === null ||
      compareStretchPlaces(reach.before, holding.before) > 0
    ) {
      holding = reach;
    }
  }
  return holding;
}

function isOpen<Reach extends PairReach>(
  reach: Reach,
): reach is OpenReach<Reach> {
  return reach.before !== null;
}

/** Whether a message sent at `place` is in what was read back to `before`. */
export function isReadBackTo(
  before: StretchPlace | null,
  place: StretchPlace,
): boolean {
  return before === null || compareStretchPlaces(place, before) >= 0;
}
