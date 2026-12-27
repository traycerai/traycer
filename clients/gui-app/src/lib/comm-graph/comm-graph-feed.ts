import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";

/**
 * The account's computers, or `null` until their list has been read
 * (`useListedHosts`).
 */
export type CommGraphDirectory = ReadonlyArray<HostDirectoryEntry> | null;

const PERSON_FEED = "person";
const TEAM_FEED = "team:";

/**
 * By computer, which feed of a task's messages it reads: the person's own, or
 * one for each team, whose computers all read its environment's. The pool reads
 * the person's. A computer that is not listed has none: nobody can say whose
 * messages it would bring, so it is not asked.
 *
 * A listed computer that names no owner is the person's, as in the host list.
 * This machine is one while it is not enrolled: its host then reads with the
 * sign-in of the person at it.
 *
 * Each feed numbers its messages for itself. A version, a cursor and a deletion
 * boundary are good with every computer of the feed they came from, and mean
 * nothing in another.
 *
 * It is what the computers read now. What was read earlier keeps the feed it was
 * read from: a computer can change owners.
 */
export function commGraphFeedsOf(
  directory: CommGraphDirectory,
): ReadonlyMap<string, string> {
  return new Map([
    [POOL_HOST_ID, PERSON_FEED],
    ...(directory ?? []).map((entry): [string, string] => [
      entry.hostId,
      feedOfListed(entry),
    ]),
  ]);
}

function feedOfListed({ owner }: HostDirectoryEntry): string {
  return owner?.kind === "team" ? `${TEAM_FEED}${owner.id}` : PERSON_FEED;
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

/** Whether `feed` is a team's that `directory`, once known, has a computer of. */
export function isListedTeamCommGraphFeed(
  feed: string,
  directory: CommGraphDirectory,
): boolean {
  return (
    !isPersonCommGraphFeed(feed) &&
    (directory === null ||
      directory.some((entry) => feedOfListed(entry) === feed))
  );
}
