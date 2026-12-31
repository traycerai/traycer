import { create } from "zustand";
import type { StreamSyncingSpell } from "@/lib/sync/stream-syncing-state";

/**
 * Lower ranks win. When streams drop together, each inner surface takes
 * over as the outer one recovers, keeping the indicator continuous.
 */
export const SURFACE_SYNC_RANK = {
  /** This client's whole transport. Nothing below it is meaningful while it is down. */
  session: 0,
  /** The Epic's stream: the canvas, the tab list and every sidebar panel. */
  epic: 1,
  /** One chat's stream: its transcript alone. */
  chat: 2,
} as const;

export interface SurfaceSyncEntry {
  /** Host-scoped tie-breaker because different hosts can mint the same ID. */
  readonly key: string;
  /** See {@link SURFACE_SYNC_RANK}. */
  readonly rank: number;
  /** Names what is re-syncing for a screen reader ("Task", "Chat"). */
  readonly label: string;
  readonly spell: StreamSyncingSpell;
  /** Wakes THIS surface's own transport. `null` when there is none to wake. */
  readonly wake: (() => void) | null;
}

interface SurfaceSyncState {
  /**
   * Key by publisher token so unmounting one of two components showing
   * the same surface cannot withdraw the other's entry.
   */
  readonly entries: Readonly<Record<string, SurfaceSyncEntry>>;
  readonly publish: (token: string, entry: SurfaceSyncEntry) => void;
  readonly withdraw: (token: string) => void;
}

/**
 * The renderer sits above publishers across the tree. One shared element
 * keeps its position and CSS animation through stream handoffs.
 */
export const useSurfaceSyncStore = create<SurfaceSyncState>()((set) => ({
  entries: {},
  publish: (token, entry) => {
    set((state) => {
      const current = Object.hasOwn(state.entries, token)
        ? state.entries[token]
        : null;
      if (
        current !== null &&
        current.key === entry.key &&
        current.rank === entry.rank &&
        current.label === entry.label &&
        current.wake === entry.wake &&
        current.spell.syncing === entry.spell.syncing &&
        current.spell.escalated === entry.spell.escalated
      ) {
        // Identical report. Returning the same state keeps the consumer from
        // re-rendering on every publish, which surfaces do on every render.
        return state;
      }
      return { entries: { ...state.entries, [token]: entry } };
    });
  },
  withdraw: (token) => {
    set((state) => {
      if (!Object.hasOwn(state.entries, token)) return state;
      const next = { ...state.entries };
      delete next[token];
      return { entries: next };
    });
  },
}));

/**
 * The one surface whose indicator should be on screen, or `null` when none is.
 *
 * Ties break on the key so the answer is stable: two surfaces at the same rank
 * (two chats, if a future layout shows two at once) must not swap the
 * indicator's subject back and forth as unrelated state churns.
 */
export function resolveSurfaceSync(
  entries: Readonly<Record<string, SurfaceSyncEntry>>,
): { readonly key: string; readonly entry: SurfaceSyncEntry } | null {
  let best: { key: string; entry: SurfaceSyncEntry } | null = null;
  for (const entry of Object.values(entries)) {
    if (!entry.spell.syncing) continue;
    if (
      best === null ||
      entry.rank < best.entry.rank ||
      (entry.rank === best.entry.rank && entry.key < best.key)
    ) {
      best = { key: entry.key, entry };
    }
  }
  return best;
}
