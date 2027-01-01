import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { installCrossWindowRehydrate } from "@/lib/persist/cross-window-rehydrate";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { basePersistOptions } from "@/lib/persist/persist-options";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { persistRouted } from "@/lib/persist/routed-persist";

/** The two windows that ask before a bot goes, each with a choice of its own. */
export type BotLeaveWindow = "archive" | "delete";

/** `inner-worktrees` asks before a worktree goes with the ones inside it. */
export type ConfirmWindow = BotLeaveWindow | "inner-worktrees";

/**
 * Who isn't asked by one of these windows, on this device: a key for each
 * person and window. "Don't ask again" or "always allow" in the window adds it,
 * and the window's switch in Settings adds it and takes it away.
 */
interface BotRulesListState {
  readonly skipped: Readonly<Record<string, true>>;
}

const PERSIST_KEY = persistKey(STORE_KEYS.botRulesListHidden);

function skippedKey(viewerUserId: string, window: ConfirmWindow): string {
  return `${viewerUserId}:${window}`;
}

/** An entry that isn't a choice reads as none: the window asks. */
function persistedSkipped(persisted: unknown): Record<string, true> {
  if (typeof persisted !== "object" || persisted === null) return {};
  if (!("skipped" in persisted)) return {};
  const { skipped } = persisted;
  if (typeof skipped !== "object" || skipped === null) return {};
  const kept: Record<string, true> = {};
  for (const [key, value] of Object.entries(skipped)) {
    if (value === true) kept[key] = true;
  }
  return kept;
}

export const useBotRulesListStore = create<BotRulesListState>()(
  persistRouted((): BotRulesListState => ({ skipped: {} }), {
    ...basePersistOptions(PERSIST_KEY),
    storage: createJSONStorage(() => preferenceStorage),
    merge: (persisted) => ({ skipped: persistedSkipped(persisted) }),
    partialize: (state) => ({ skipped: state.skipped }),
  }),
);
installCrossWindowRehydrate(useBotRulesListStore, PERSIST_KEY);

export function botConfirmSkipped(
  viewerUserId: string,
  window: ConfirmWindow,
): boolean {
  return selectBotConfirmSkipped(
    viewerUserId,
    window,
  )(useBotRulesListStore.getState());
}

export function selectBotConfirmSkipped(
  viewerUserId: string,
  window: ConfirmWindow,
): (state: BotRulesListState) => boolean {
  return (state) =>
    Object.hasOwn(state.skipped, skippedKey(viewerUserId, window));
}

export function setBotConfirmSkipped(
  viewerUserId: string,
  window: ConfirmWindow,
  skip: boolean,
): void {
  const { [skippedKey(viewerUserId, window)]: _removed, ...others } =
    useBotRulesListStore.getState().skipped;
  const skipped: Record<string, true> = others;
  if (skip) skipped[skippedKey(viewerUserId, window)] = true;
  try {
    useBotRulesListStore.setState({ skipped });
  } catch {
    // A write the storage refuses still counts in this window.
  }
}
