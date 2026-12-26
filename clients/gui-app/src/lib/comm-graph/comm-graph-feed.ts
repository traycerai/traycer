import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";

const PERSON_FEED = "person";

/**
 * Which feed of a task's messages the computer `hostId` reads: the person's
 * own, or one for each team, whose computers all read its environment's.
 * `null` while that is not known: the directory does not list the computer, or
 * names no owner for it, as for this machine's own until the registry answers.
 *
 * Each feed numbers its messages for itself. A version, a cursor and a deletion
 * boundary are good with every computer of the feed they came from, and mean
 * nothing in another.
 */
export function commGraphFeedOf(
  hostId: string,
  directory: ReadonlyArray<HostDirectoryEntry> | undefined,
): string | null {
  if (hostId === POOL_HOST_ID) return PERSON_FEED;
  const owner = directory?.find((entry) => entry.hostId === hostId)?.owner;
  if (owner === undefined || owner === null) return null;
  return owner.kind === "team" ? `team:${owner.id}` : PERSON_FEED;
}

/**
 * Whether `feed` is the person's own. Only there does the cloud answer for the
 * person, so only there does a refusal mean that they may not read the task. A
 * team's computer asks as its environment, and is refused every task that the
 * environment does not hold.
 */
export function isPersonCommGraphFeed(feed: string): boolean {
  return feed === PERSON_FEED;
}

/**
 * What stands for the feed of a computer whose feed is not known: one that no
 * other computer shares.
 */
export function ownCommGraphFeed(hostId: string): string {
  return `computer:${hostId}`;
}
