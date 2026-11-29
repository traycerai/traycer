import { create } from "zustand";

interface ScreencastArmedState {
  /**
   * Every armed tile, by its input owner id, with the way to tell that tile's
   * page that every key it still believes is held is up. Published by each
   * owner because the app keybinding registry has no other way to reach it.
   *
   * Needed the moment an app action can fire while a tile is armed: the tile
   * forwards a bare modifier keydown to the page as soon as it is pressed, and
   * an action that takes focus out of the tile's IME input (the palette, a new
   * terminal, closing the epic) means the matching keyup never arrives there.
   * The page would go on believing Cmd is down for the rest of its life. This
   * is the same release the controller already performs for its own chords
   * (`mod+l` / `mod+t` / `mod+w`), reached from the one place that owns the
   * others.
   *
   * Keyed rather than single, because two tiles can be armed at once (split
   * panes, a pre-armed tile beside a clicked one): the release belongs to the
   * tile the key was pressed in, never to whichever armed last.
   */
  readonly owners: ReadonlyMap<string, () => void>;
  readonly claim: (ownerId: string, releasePageKeys: () => void) => void;
  readonly release: (ownerId: string) => void;
}

const ARMED_INPUT_ATTRIBUTE = "data-screencast-armed";

/**
 * Marks an armed tile's page input, the hidden IME field that forwards keys to
 * the page, with the tile's owner id. The app skips its own actions only for a
 * key pressed there, because only there does the tile send what it does not
 * claim to the page. A key pressed anywhere else, the tile's own address field
 * included, reaches no page, so the app keeps it, while the tile stays armed.
 */
export function screencastArmedInputAttributes(ownerId: string): {
  readonly [ARMED_INPUT_ATTRIBUTE]: string;
} {
  return { [ARMED_INPUT_ATTRIBUTE]: ownerId };
}

/**
 * The armed tile whose page input a key event started in, or `null` when it
 * started anywhere else or in a tile that is no longer armed.
 */
export function armedScreencastInputOwner(
  target: EventTarget | null,
): string | null {
  if (!(target instanceof Element)) return null;
  const ownerId = target
    .closest(`[${ARMED_INPUT_ATTRIBUTE}]`)
    ?.getAttribute(ARMED_INPUT_ATTRIBUTE);
  if (ownerId === undefined || ownerId === null) return null;
  return useScreencastArmedStore.getState().owners.has(ownerId)
    ? ownerId
    : null;
}

export const useScreencastArmedStore = create<ScreencastArmedState>((set) => ({
  owners: new Map(),
  claim: (ownerId, releasePageKeys) =>
    set((state) => ({
      owners: new Map(state.owners).set(ownerId, releasePageKeys),
    })),
  release: (ownerId) =>
    set((state) => {
      if (!state.owners.has(ownerId)) return state;
      const owners = new Map(state.owners);
      owners.delete(ownerId);
      return { owners };
    }),
}));
