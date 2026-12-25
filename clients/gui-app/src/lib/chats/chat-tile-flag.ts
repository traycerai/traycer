import { useEffect, useSyncExternalStore } from "react";

/**
 * A yes that live chat tiles say about themselves, by instance. A tile paints
 * in the stable surface host, apart from the tab body that decides to swap it
 * for the published copy, so the body reads it here and not through a context.
 */
export interface ChatTileFlag {
  readonly set: (instanceId: string, on: boolean) => void;
  readonly has: (instanceId: string) => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createChatTileFlag(): ChatTileFlag {
  const tiles = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    set: (instanceId, on) => {
      if (tiles.has(instanceId) === on) return;
      if (on) tiles.add(instanceId);
      else tiles.delete(instanceId);
      for (const listener of [...listeners]) listener();
    },
    has: (instanceId) => tiles.has(instanceId),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useChatTileFlag(
  flag: ChatTileFlag,
  instanceId: string,
): boolean {
  return useSyncExternalStore(flag.subscribe, () => flag.has(instanceId));
}

const screenKeepingChatTiles = createChatTileFlag();

/**
 * Whether the live tile `instanceId` keeps its screen while the peer that
 * serves its chat changes: no published copy takes its place meanwhile.
 */
export function useChatTileKeepsScreen(instanceId: string): boolean {
  return useChatTileFlag(screenKeepingChatTiles, instanceId);
}

/** States {@link useChatTileKeepsScreen} for a mounted tile. */
export function useReportChatTileKeepsScreen(
  instanceId: string,
  keeps: boolean,
): void {
  useEffect(() => {
    screenKeepingChatTiles.set(instanceId, keeps);
    return () => {
      screenKeepingChatTiles.set(instanceId, false);
    };
  }, [instanceId, keeps]);
}
