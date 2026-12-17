/**
 * How far ahead of a scrolling reader a ranged source is read: one rule over
 * two measurements, how long the source takes to answer a read and how far
 * the reader moves while it waits.
 *
 * - The LEAD is the rows a reader covers during one reply: what its window
 *   moved through during the last reply time, signed by direction. That is
 *   scroll speed times reply time measured directly, so there is no sampling
 *   window to choose: the reply time is the window. A read is due once fewer
 *   rows than the lead are held beyond the window's leading edge.
 * - The PAGE is the grid unit that holds the lead: the fewest whole units at
 *   least as long as it, within the source's cap on one read.
 * - The REPLY TIME is the longest reply to a read that extended what a reader
 *   held. A first read also includes the source preparing what it reads,
 *   which says nothing about the next page, so the first reply stands in only
 *   until an extension is answered. The longest, not the latest: a link that
 *   slows after a fast reply would bring the stalls back.
 *
 * No multiplier: the margin is in taking the longest reply. Nothing here knows
 * what is read; the caller owns its grid, its cap, and when a new connection
 * starts measuring again.
 */

/** Where a reader's window was at one moment, offsets end exclusive. */
export interface ReaderPosition {
  readonly at: number;
  readonly start: number;
  readonly end: number;
}

/** A connection's reply time, `null` before any reply. */
export interface ReplyTime {
  readonly ms: number;
  /** Measured on an extending read, not the first reply standing in. */
  readonly extension: boolean;
}

/** The reply time after one more reply, `extension` when it answered an extending read. */
export function withReplyTime(
  current: ReplyTime | null,
  ms: number,
  extension: boolean,
): ReplyTime {
  if (current === null) return { ms, extension };
  if (!extension) return current;
  return {
    ms: current.extension ? Math.max(current.ms, ms) : ms,
    extension: true,
  };
}

/**
 * The rows the reader moved through during the last `replyMs` before `now`
 * (positive forward, toward higher offsets; negative back; zero at rest), and
 * the positions still needed to measure it next time: those within the reply
 * time and the latest one before it, where the window was when it began. With
 * no reply time yet nothing is measured and only the latest position is kept.
 */
export function readerMovement(
  positions: readonly ReaderPosition[],
  now: number,
  replyMs: number | null,
): { readonly rows: number; readonly kept: readonly ReaderPosition[] } {
  if (positions.length === 0) return { rows: 0, kept: positions };
  const latest = positions[positions.length - 1];
  if (replyMs === null) return { rows: 0, kept: [latest] };
  const since = now - replyMs;
  let first = 0;
  for (let index = 1; index < positions.length; index += 1) {
    if (positions[index].at > since) break;
    first = index;
  }
  const base = positions[first];
  const kept = first === 0 ? positions : positions.slice(first);
  if (latest.start > base.start) return { rows: latest.end - base.end, kept };
  if (latest.start < base.start)
    return { rows: latest.start - base.start, kept };
  return { rows: 0, kept };
}

/**
 * The page that holds a lead of `lead` rows: the fewest whole `unit`-row grid
 * units at least as long as it, at least one, and no more than fit in
 * `maxRows`, the source's cap on one read.
 */
export function readAheadPageRows(
  lead: number,
  unit: number,
  maxRows: number,
): number {
  const units = Math.max(1, Math.ceil(Math.abs(lead) / unit));
  return Math.min(units, Math.max(1, Math.floor(maxRows / unit))) * unit;
}
