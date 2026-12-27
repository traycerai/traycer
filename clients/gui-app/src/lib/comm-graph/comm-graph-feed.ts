import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";

/** The computers the app knows, `undefined` while that is not known yet. */
export type CommGraphDirectory = ReadonlyArray<HostDirectoryEntry> | undefined;

const PERSON_FEED = "person";
const TEAM_FEED = "team:";
const COMPUTER_FEED = "computer:";

/**
 * Which feed of a task's messages the computer `hostId` reads: the person's
 * own, or one for each team, whose computers all read its environment's.
 * `null` while that is not known: the directory does not list the computer, or
 * names no owner for it, as for this machine's own until the registry answers.
 *
 * Each feed numbers its messages for itself. A version, a cursor and a deletion
 * boundary are good with every computer of the feed they came from, and mean
 * nothing in another.
 *
 * It is what the computer reads now. What was read earlier keeps the feed it was
 * read from: a computer can change owners.
 */
export function commGraphFeedOf(
  hostId: string,
  directory: CommGraphDirectory,
): string | null {
  if (hostId === POOL_HOST_ID) return PERSON_FEED;
  const owner = directory?.find((entry) => entry.hostId === hostId)?.owner;
  if (owner === undefined || owner === null) return null;
  return owner.kind === "team" ? teamFeed(owner.id) : PERSON_FEED;
}

function teamFeed(teamId: string): string {
  return `${TEAM_FEED}${teamId}`;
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

export function isTeamCommGraphFeed(feed: string): boolean {
  return feed.startsWith(TEAM_FEED);
}

/** Whether `feed` is a team's that `directory`, once known, has a computer of. */
export function isListedTeamCommGraphFeed(
  feed: string,
  directory: CommGraphDirectory,
): boolean {
  if (!isTeamCommGraphFeed(feed)) return false;
  return (
    directory === undefined ||
    directory.some(
      ({ owner }) => owner?.kind === "team" && teamFeed(owner.id) === feed,
    )
  );
}

/**
 * What stands for the feed of a computer whose feed is not known: one that no
 * other computer shares.
 */
export function ownCommGraphFeed(hostId: string): string {
  return `${COMPUTER_FEED}${hostId}`;
}

/** Whether `feed` only stands for a computer's (`ownCommGraphFeed`). */
export function isUnverifiedCommGraphFeed(feed: string): boolean {
  return feed.startsWith(COMPUTER_FEED);
}

/**
 * `feed`, or the one it stood for once `directory` names that computer's owner.
 * `null` when the directory is known and does not list the computer: nothing
 * then says what was read through it.
 */
export function verifiedCommGraphFeed(
  feed: string,
  directory: CommGraphDirectory,
): string | null {
  if (!isUnverifiedCommGraphFeed(feed) || directory === undefined) return feed;
  const hostId = feed.slice(COMPUTER_FEED.length);
  if (!directory.some((entry) => entry.hostId === hostId)) return null;
  return commGraphFeedOf(hostId, directory) ?? feed;
}
