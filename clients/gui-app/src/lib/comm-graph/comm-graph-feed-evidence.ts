/**
 * What the feed a task's surfaces share has brought, by the feed of the cloud
 * (`commGraphFeedOf`) that each frame was read from.
 *
 * The shared one keeps a single cursor whoever relays it, and its relays need
 * not all read one feed. What a frame says holds in the feed its computer read
 * as it came, also after that computer has changed owners. So the feed is noted
 * with the frame. Only one that was not known then is decided later, once: it is
 * the person's, or cannot be told any more.
 */
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  isUnverifiedCommGraphFeed,
  verifiedCommGraphFeed,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";

/** Frames of one feed, up to where the next run begins. */
interface FeedRun {
  /** `null` when it can no longer be said which feed they were read from. */
  readonly feed: string | null;
  /** Where the shared cursor stood before the first of them. */
  readonly after: HostCommunicationGraphCloudFeedCursor | null;
}

export interface CommGraphFeedEvidence {
  /** The frames that brought the shared feed on, in their order. */
  readonly runs: ReadonlyArray<FeedRun>;
  /**
   * Every row up to this ingest version is held or has been deleted. It counts
   * in one feed only while all that is noted here is of that one
   * (`settledCommGraphFeed`).
   */
  readonly version: number;
  /** By feed, the ingest version below which the cloud has deleted every row. */
  readonly deletedBelow: ReadonlyMap<string, number>;
}

/** The rows the shared feed holds from the cloud, and what is known of them. */
export interface CommGraphCloudLog {
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly evidence: CommGraphFeedEvidence;
}

export const EMPTY_COMM_GRAPH_LOG: CommGraphCloudLog = {
  events: [],
  evidence: { runs: [], version: 0, deletedBelow: new Map() },
};

export function isCommGraphCursorAfter(
  candidate: HostCommunicationGraphCloudFeedCursor,
  current: HostCommunicationGraphCloudFeedCursor | null,
): boolean {
  return (
    current === null ||
    candidate.ingestVersion > current.ingestVersion ||
    (candidate.ingestVersion === current.ingestVersion &&
      candidate.eventId > current.eventId)
  );
}

/** `evidence` once a frame of `feed` has brought the shared feed on. */
export function withCommGraphProgress(
  evidence: CommGraphFeedEvidence,
  { feed, after, version }: FeedRun & { readonly version: number },
): CommGraphFeedEvidence {
  const last = evidence.runs.at(-1);
  return {
    ...evidence,
    runs:
      last !== undefined && last.feed === feed
        ? evidence.runs
        : [...evidence.runs, { feed, after }],
    version: Math.max(evidence.version, version),
  };
}

/** `evidence` once the cloud has deleted every row of `feed` below `below`. */
export function withCommGraphDeletion(
  evidence: CommGraphFeedEvidence,
  feed: string | null,
  below: number,
): CommGraphFeedEvidence {
  if (feed === null || below <= (evidence.deletedBelow.get(feed) ?? 0)) {
    return evidence;
  }
  return {
    ...evidence,
    deletedBelow: new Map(evidence.deletedBelow).set(feed, below),
  };
}

/** `evidence` with the feeds that were not known as `directory` names them. */
export function namedCommGraphEvidence(
  evidence: CommGraphFeedEvidence,
  directory: CommGraphDirectory,
): CommGraphFeedEvidence {
  const name = (feed: string | null): string | null =>
    feed === null ? null : verifiedCommGraphFeed(feed, directory);
  const feeds = [
    ...evidence.runs.map((run) => run.feed),
    ...evidence.deletedBelow.keys(),
  ];
  if (feeds.every((feed) => name(feed) === feed)) return evidence;
  return [...evidence.deletedBelow].reduce<CommGraphFeedEvidence>(
    (named, [feed, below]) => withCommGraphDeletion(named, name(feed), below),
    {
      ...evidence,
      runs: evidence.runs.map((run) => ({ ...run, feed: name(run.feed) })),
      deletedBelow: new Map(),
    },
  );
}

/**
 * The one feed that `evidence.version` counts in, or `null` when the shared feed
 * has read more than one, if only of a deletion there, or one that is not known.
 */
export function settledCommGraphFeed({
  runs,
  deletedBelow,
}: CommGraphFeedEvidence): string | null {
  const feeds = new Set([
    ...runs.map((run) => run.feed),
    ...deletedBelow.keys(),
  ]);
  const [feed] = feeds;
  return feeds.size === 1 && feed !== null && !isUnverifiedCommGraphFeed(feed)
    ? feed
    : null;
}

/** The feed that `event`, a row of the shared one, was read from. */
export function commGraphFeedOfRow(
  { runs }: CommGraphFeedEvidence,
  event: CommGraphEvent,
): string | null {
  const place = {
    ingestVersion: event.ingestVersion ?? 0,
    eventId: event.eventId ?? "",
  };
  const run = runs.findLast(({ after }) =>
    isCommGraphCursorAfter(place, after),
  );
  return run?.feed ?? null;
}
