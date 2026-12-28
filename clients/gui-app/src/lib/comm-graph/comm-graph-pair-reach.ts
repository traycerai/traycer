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
import { COMM_GRAPH_PICTURE_BEHIND } from "@/lib/comm-graph/comm-graph-picture";
import {
  compareStretchPlaces,
  STRETCH_PAGE_ROWS,
  type StretchPlace,
} from "@/lib/comm-graph/held-stretch";

/**
 * How many pages with nothing to show are read of one feed before the reader is
 * asked again: as many pages of the feed as the graph's own picture takes.
 */
const SILENT_PAGES = Math.ceil(
  (COMM_GRAPH_PICTURE_BEHIND + 1) / STRETCH_PAGE_ROWS,
);

/** How far back one feed was read, from the newest message on. */
export interface PairReach {
  /** Where its next older page starts, `null` once its first message is in. */
  readonly before: StretchPlace | null;
  /** How many of its pages in a row had nothing to show. */
  readonly silentPages: number;
}

type OpenReach<Reach extends PairReach> = Reach & {
  readonly before: StretchPlace;
};

export function pairReachFrom(before: StretchPlace | null): PairReach {
  return { before, silentPages: 0 };
}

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

/** `reach` with its next page in, which leads on to `next`. */
export function withPairReachPage<Reach extends PairReach>(
  reach: Reach,
  next: StretchPlace | null,
  isSilent: boolean,
): Reach {
  return {
    ...reach,
    before: next,
    silentPages: isSilent ? reach.silentPages + 1 : 0,
  };
}

/** Whether the reader is to say that it goes on. */
export function isPairReachPaused({ before, silentPages }: PairReach): boolean {
  return before !== null && silentPages >= SILENT_PAGES;
}

/** The reader has said so. */
export function withPairReachAsked<Reach extends PairReach>(
  reach: Reach,
): Reach {
  return reach.silentPages === 0 ? reach : { ...reach, silentPages: 0 };
}
