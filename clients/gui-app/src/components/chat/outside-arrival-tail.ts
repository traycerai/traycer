import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";

export interface OutsideArrivalTail {
  readonly key: string;
  readonly baselineEpoch: number;
}

/**
 * Walk only the new suffix of the source transcript. A closed line can keep
 * its last display key through many arrivals. Without the previous tail in
 * this revision, a new-looking suffix could just be older history loading.
 */
export function appendedOutsideArrival(
  rows: readonly TranscriptListRow[],
  previous: OutsideArrivalTail,
  targets: FoldedOutsideRows["targets"],
): boolean {
  if (targets.size === 0) return false;
  let arrived = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.key === previous.key) return arrived;
    if (arrived || !targets.has(row.key)) continue;
    arrived =
      (row.kind === "placeholder" && row.entry?.outside?.kind === "arrival") ||
      (row.kind === "hydrated" && row.model.externalMessage !== undefined);
  }
  return false;
}
