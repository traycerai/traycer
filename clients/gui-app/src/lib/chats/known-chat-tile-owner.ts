import { useSyncExternalStore } from "react";

/** A chat tab of a task, as its canvas holds it. */
export interface ChatTabIdentity {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly instanceId: string;
  /** The owner the tab names. */
  readonly ownerUserId: string | undefined;
}

/** A chat tab that is asked about: it may be closed, or not known. */
export type AskedChatTab = Omit<ChatTabIdentity, "instanceId"> & {
  readonly instanceId: string | null;
};

type ReadTabOwner = (tab: ChatTabIdentity) => string | null;

/** The agreed owner, undefined for no evidence, null when the evidence conflicts. */
export function knownChatTabOwner(
  tab: AskedChatTab,
): string | undefined | null {
  const { instanceId } = tab;
  if (instanceId === null) return tab.ownerUserId;
  const owners = ownersOfChatTab({ ...tab, instanceId });
  const owner = owners.at(0);
  if (owner === undefined) return undefined;
  return owners.every((known) => known === owner) ? owner : null;
}

/**
 * The two readers register themselves as they load. The canvas's own opens ask
 * here and never import them: they lead to the session controller, which needs
 * `epic-parking.ts` first, and that imports the opens. A reader that has not
 * loaded has no tab to tell of.
 */
let readShownOwner: ReadTabOwner = () => null;
let readAwaitedOwner: ReadTabOwner = () => null;

const listeners = new Set<() => void>();
let revision = 0;

/** `read` answers whose chat a mounted tab shows, or showed last. */
export function readShownChatTileOwnerWith(read: ReadTabOwner): void {
  readShownOwner = read;
}

/** `read` answers whose chat an open by address waits for. */
export function readAwaitedChatTileOwnerWith(read: ReadTabOwner): void {
  readAwaitedOwner = read;
}

/** Called by a reader whenever its answer for any tab may have changed. */
export function noteKnownChatTileOwnersChanged(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/** Everybody whose chat a tab may be: one it shows, names or waits for. */
export function ownersOfChatTab(tab: ChatTabIdentity): readonly string[] {
  return [
    readShownOwner(tab),
    tab.ownerUserId ?? null,
    readAwaitedOwner(tab),
  ].filter((owner) => owner !== null);
}

/** What a chat tab is to one owner. */
export type ChatTabStanding = "own" | "other" | "unknown";

/**
 * What a tab is to `ownerUserId` by the chat it shows, the owner it names and
 * the one its open waits for. Any of them that names somebody else makes it
 * another owner's, whatever the rest says: a tab that names one owner and shows
 * another's chat can change to the first one's at any time, so it is neither's.
 */
export function chatTabStanding(
  tab: ChatTabIdentity,
  ownerUserId: string,
): ChatTabStanding {
  const owner = knownChatTabOwner(tab);
  if (owner === undefined) return "unknown";
  return owner === ownerUserId ? "own" : "other";
}

/**
 * Whether the tab can be `ownerUserId`'s: nothing says that it is another
 * owner's. Where no tab is at hand (`instanceId` `null`), by the owner named.
 */
export function canBeTabOf(ownerUserId: string, tab: AskedChatTab): boolean {
  const { instanceId } = tab;
  return instanceId === null
    ? tab.ownerUserId === undefined || tab.ownerUserId === ownerUserId
    : chatTabStanding({ ...tab, instanceId }, ownerUserId) !== "other";
}

/** What a tab shows and waits for changes without a change to the tab. */
export function subscribeKnownChatTileOwners(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A number that changes whenever {@link chatTabStanding} may answer anew. */
export function useKnownChatTileOwnersRevision(): number {
  return useSyncExternalStore(subscribeKnownChatTileOwners, () => revision);
}
