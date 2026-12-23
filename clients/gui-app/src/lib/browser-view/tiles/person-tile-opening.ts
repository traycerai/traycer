import { useSyncExternalStore } from "react";

/**
 * The tile a person last opened or switched to in this window.
 *
 * A browser tile on screen says nothing about who put it there: a restored
 * layout, a reconnect and a tab the host pushed all show one with nobody
 * asking. The host moves a shared browser to this desktop when a person opens
 * one of its tabs here, and that move reloads its pages, so the tile has to
 * know the difference. Whoever handles the person's press notes it here;
 * pressing inside a page, or activating its pane, is not an opening.
 */
interface PersonTileOpening {
  readonly instanceId: string;
  readonly openedAt: number;
}

/**
 * How long an opening may wait for the tile's session to be known and its page
 * to be live. Past it the person has moved on, and a move would come from
 * nowhere.
 */
const PERSON_TILE_OPENING_MAX_AGE_MS = 10_000;

let opening: PersonTileOpening | null = null;
const listeners = new Set<() => void>();

function publish(next: PersonTileOpening | null): void {
  opening = next;
  for (const listener of [...listeners]) listener();
}

export function notePersonTileOpening(instanceId: string): void {
  publish({ instanceId, openedAt: Date.now() });
}

/** Spends the opening of `instanceId`. Answers whether it was still current. */
export function takePersonTileOpening(instanceId: string): boolean {
  if (opening?.instanceId !== instanceId) return false;
  const { openedAt } = opening;
  publish(null);
  return Date.now() - openedAt <= PERSON_TILE_OPENING_MAX_AGE_MS;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePersonOpenedTile(instanceId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => opening?.instanceId === instanceId,
  );
}
