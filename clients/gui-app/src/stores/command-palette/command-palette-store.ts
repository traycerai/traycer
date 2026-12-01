/**
 * Zustand store for the command palette. `open` + `query` are
 * session-only; `recentIds` + `pinnedIds` persist. Scope is derived
 * live from the leading prefix character of `query` - see
 * `src/lib/commands/scopes.ts` - and therefore does not live in
 * the store.
 *
 * Schema breaks bump the persist `version` (no `migrate`), which makes
 * zustand discard the old blob and reboot from initial state.
 */
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { installCrossWindowFollow } from "@/lib/persist/cross-window-rehydrate";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import {
  addToDeviceList,
  DEVICE_PREFERENCE_LISTS,
  removeFromDeviceList,
} from "@/lib/persist/device-preference-lists";

const RECENTS_LIMIT = DEVICE_PREFERENCE_LISTS["palette-recents"].cap;
const PINNED_LIMIT = DEVICE_PREFERENCE_LISTS["palette-pins"].cap;
export const COMMAND_PALETTE_PERSIST_KEY = persistKey(
  STORE_KEYS.commandPalette,
);

export interface CommandPaletteState {
  readonly open: boolean;
  readonly query: string;
  readonly recentIds: ReadonlyArray<string>;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly setOpen: (open: boolean) => void;
  readonly setQuery: (query: string) => void;
  readonly recordUse: (id: string) => void;
  readonly togglePin: (id: string) => boolean;
  readonly clearRecents: () => void;
}

export const useCommandPaletteStore = create<CommandPaletteState>()(
  persistRouted(
    (set, get) => ({
      open: false,
      query: "",
      recentIds: [],
      pinnedIds: [],

      setOpen: (open) => {
        set((state) => {
          if (state.open === open) return state;
          if (open) return { open: true, query: "" };
          return { open: false };
        });
      },

      setQuery: (query) => {
        set((state) => (state.query === query ? state : { query }));
      },

      recordUse: (id) => {
        withPreferenceOperation(
          { kind: "list-add", list: "palette-recents", item: id },
          () => {
            set((state) => {
              const added = addToDeviceList(
                state.recentIds,
                id,
                "palette-recents",
              );
              return added.kind === "applied"
                ? { recentIds: added.list }
                : state;
            });
          },
        );
      },

      togglePin: (id) => {
        const { pinnedIds } = get();
        if (pinnedIds.includes(id)) {
          withPreferenceOperation(
            { kind: "list-remove", list: "palette-pins", item: id },
            () => {
              set((state) => ({
                pinnedIds: removeFromDeviceList(state.pinnedIds, id),
              }));
            },
          );
          return true;
        }
        const added = addToDeviceList(pinnedIds, id, "palette-pins");
        if (added.kind === "refused") return false;
        // Main decides against the live list: a pin another window took the
        // last slot for is withdrawn by its answer, and refused.
        withPreferenceOperation(
          { kind: "list-add", list: "palette-pins", item: id },
          () => {
            set((state) => {
              const next = addToDeviceList(state.pinnedIds, id, "palette-pins");
              return next.kind === "applied" ? { pinnedIds: next.list } : state;
            });
          },
        );
        return true;
      },

      clearRecents: () => {
        if (get().recentIds.length === 0) return;
        withPreferenceOperation(
          { kind: "list-clear", list: "palette-recents" },
          () => {
            set({ recentIds: [] });
          },
        );
      },
    }),
    {
      ...basePersistOptions(COMMAND_PALETTE_PERSIST_KEY),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({
        recentIds: state.recentIds,
        pinnedIds: state.pinnedIds,
      }),
    },
  ),
);

// Another window's pin or recent reaches this one, and main's answer
// withdraws a pin it refused. A clear leaves what this window holds, which
// its next write puts back.
installCrossWindowFollow(useCommandPaletteStore, COMMAND_PALETTE_PERSIST_KEY);

export const COMMAND_PALETTE_LIMITS = {
  recents: RECENTS_LIMIT,
  pinned: PINNED_LIMIT,
} as const;
