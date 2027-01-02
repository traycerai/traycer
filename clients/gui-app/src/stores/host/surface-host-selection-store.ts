import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type PersistStorage,
} from "zustand/middleware";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  isSurfacePinDeposed,
  type SurfacePinFleetView,
} from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import {
  basePersistOptions,
  CURRENT_PERSIST_VERSION,
  surfaceHostSelectionKey,
} from "@/lib/persist";
import {
  accountPreferenceStorage,
  desktopPreferencesBridged,
  withPreferenceOperation,
  withPreferenceBaseline,
  type PreferencePinChange,
} from "@/lib/persist/preference-storage";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  isWindowComposerSurfaceKey,
  SURFACE_KEY_SEP,
  surfaceHostKey,
  type SurfaceKind,
} from "@/stores/host/surface-host-key";

export { isWindowComposerSurfaceKey, surfaceHostKey, type SurfaceKind };

/**
 * Per-surface host pin. `null` follows the surface's derived default, falling
 * back to `effective` when it has no usable default.
 */
export type SurfaceHostSelection = string | null;

export const BROWSER_SURFACE_WINDOW_ID = "browser";

export function resolveSurfaceWindowId(windowId: string | null): string {
  return windowId !== null && windowId.length > 0
    ? windowId
    : BROWSER_SURFACE_WINDOW_ID;
}

/** Sidebar panel instance: the view tab id. */
export function tabSurfaceKey(
  kind: Extract<
    SurfaceKind,
    "git-diff" | "file-tree" | "new-terminal" | "browsers"
  >,
  tabId: string,
): string {
  return surfaceHostKey(kind, tabId);
}

/** Only task panels inherit the hosts of the task's agents, never composers. */
export function isTaskPanelSurfaceKey(surfaceKey: string): boolean {
  const kind = surfaceKey.split(SURFACE_KEY_SEP, 1)[0];
  return (
    kind === "git-diff" ||
    kind === "file-tree" ||
    kind === "new-terminal" ||
    kind === "browsers"
  );
}

export function isTaskTerminalSurface(key: string): boolean {
  return key.startsWith(surfaceHostKey("new-terminal", ""));
}

/** Git-diff sidebar panel instance. `tileRef` is the view tab id. */
export function gitDiffPanelSurfaceKey(tileRef: string): string {
  return tabSurfaceKey("git-diff", tileRef);
}

/** The landing composer's window-keyed placement pin. Accepts null so the contract matches `resolveSurfaceWindowId`. */
export function composerSurfaceKey(windowId: string | null): string {
  return surfaceHostKey("composer", resolveSurfaceWindowId(windowId));
}

/**
 * The staging surface a start-page draft composes under: the window's
 * {@link composerSurfaceKey}, or - for a draft opened FOR one machine
 * (`LandingDraftTab.namedHostId`) - one of its own, so a sandbox staged for
 * the window's other drafts never takes its Send. Never a pin: nothing
 * selects a host under a draft's own key, since its host is fixed.
 */
export function landingDraftSurfaceKey(
  windowSurfaceKey: string,
  draftId: string | null,
  namedHostId: string | null,
): string {
  if (draftId === null || namedHostId === null) return windowSurfaceKey;
  return landingDraftOwnSurfaceKey(draftId);
}

const LANDING_DRAFT_OWN_SURFACE_PREFIX = surfaceHostKey("composer", "draft:");

export function landingDraftOwnSurfaceKey(draftId: string): string {
  return `${LANDING_DRAFT_OWN_SURFACE_PREFIX}${draftId}`;
}

/** The draft a {@link landingDraftOwnSurfaceKey} names, or `null` for any other key. */
export function landingDraftIdOfOwnSurfaceKey(
  surfaceKey: string,
): string | null {
  return surfaceKey.startsWith(LANDING_DRAFT_OWN_SURFACE_PREFIX)
    ? surfaceKey.slice(LANDING_DRAFT_OWN_SURFACE_PREFIX.length)
    : null;
}

/**
 * The pin a sandbox handed to a staging surface is written to. A task's stage
 * hands it to the task's next bot ({@link newBotSurfaceKey}). A stage under
 * a landing draft's own key ({@link landingDraftOwnSurfaceKey}) is a setup
 * draft's, kept apart only so that the window's other drafts never take it (a
 * draft opened for one machine stages nothing: its picker is fixed). That
 * draft is placed by the window's pin, so its sandbox goes there.
 */
export function stagedSandboxPinSurfaceKey(
  stageSurfaceKey: string,
  windowSurfaceKey: string,
): string {
  if (stageSurfaceKey.startsWith(LANDING_DRAFT_OWN_SURFACE_PREFIX))
    return windowSurfaceKey;
  const epicId = newBotTaskOfStage(stageSurfaceKey);
  return epicId === null ? stageSurfaceKey : newBotSurfaceKey(epicId);
}

/** The task whose New bot dialog stages under this key, `null` for any other. */
export function newBotTaskOfStage(stageSurfaceKey: string): string | null {
  return stageSurfaceKey.startsWith(NEW_CONVERSATION_SURFACE_PREFIX)
    ? stageSurfaceKey.slice(NEW_CONVERSATION_SURFACE_PREFIX.length)
    : null;
}

const NEW_CONVERSATION_SURFACE_PREFIX = surfaceHostKey("new-conversation", "");

/** Where a task's New bot dialog stages a sandbox. */
export function newConversationSurfaceKey(epicId: string): string {
  return `${NEW_CONVERSATION_SURFACE_PREFIX}${epicId}`;
}

/**
 * The host chosen for a task's next bot while no draft has taken it: picked in
 * an empty dialog, or a sandbox the person started for the task. A draft with
 * a host of its own never reads it.
 */
export function newBotSurfaceKey(epicId: string): string {
  return surfaceHostKey("new-bot", epicId);
}

export { isSurfacePinDeposed, type SurfacePinFleetView };

/**
 * The host a surface acts on: its pin while that pin can serve, `effective`
 * while it cannot.
 *
 * The pin itself is NEVER cleared by death - that is what makes the return
 * sticky. When the pinned host's lease is usable again this answers the pin
 * again, with no user gesture and nothing to restore.
 */
export function resolvedSurfaceHostId(
  selection: SurfaceHostSelection,
  effectiveHostId: string | null,
  fleet: SurfacePinFleetView,
): string | null {
  if (selection === null) return effectiveHostId;
  if (isSurfacePinDeposed(selection, fleet)) return effectiveHostId;
  return selection;
}

/** Whether fleet membership can establish that a saved pin should be pruned. */
export function isSurfacePinFleetKnown(fleet: SurfacePinFleetView): boolean {
  return (
    fleet.authorityAttached &&
    (fleet.membership?.complete ?? fleet.leases.length > 0)
  );
}

export function surfacePinFleetMissing(
  fleet: SurfacePinFleetView,
  hostId: string,
): boolean {
  if (!isSurfacePinFleetKnown(fleet)) return false;
  if (fleet.membership !== undefined)
    return fleetConfirmsHostAbsent(fleet.membership, hostId);
  return !fleet.leases.some((lease) => lease.hostId === hostId);
}

export type FollowingSurfaceResetListener = (input: {
  readonly previousEffectiveHostId: string | null;
  readonly nextEffectiveHostId: string | null;
}) => void;

const followingSurfaceResetListeners = new Set<FollowingSurfaceResetListener>();

/** Register a reset listener for surfaces that follow the effective host. */
export function subscribeFollowingSurfaceReset(
  listener: FollowingSurfaceResetListener,
): () => void {
  followingSurfaceResetListeners.add(listener);
  return () => {
    followingSurfaceResetListeners.delete(listener);
  };
}

/** Notify after the effective host changes. Pinned surfaces keep their pick. */
export function notifyEffectiveHostChanged(
  previousEffectiveHostId: string | null,
  nextEffectiveHostId: string | null,
): void {
  if (previousEffectiveHostId === nextEffectiveHostId) return;
  for (const listener of followingSurfaceResetListeners) {
    listener({ previousEffectiveHostId, nextEffectiveHostId });
  }
}

interface SurfaceHostSelectionStoreState {
  readonly selections: Readonly<Partial<Record<string, string>>>;
  readonly setSelection: (
    surfaceKey: string,
    selection: SurfaceHostSelection,
  ) => void;
  /**
   * Carries a selection from one surface key to another, and clears the
   * source.
   *
   * When a duplicate claims the browser tab ID, the original tab rotates
   * its ID. Move the composer's pin with the original and clear the old key
   * so the duplicate cannot inherit it.
   *
   * Refuses to overwrite a selection already at `toKey`: that is a decision
   * made under the new identity and outranks one carried from the old one.
   */
  readonly migrateSelection: (fromKey: string, toKey: string) => void;
  /**
   * Latch-on-first-use for the tree/diff class: if this instance is
   * still following, pin it to `resolvedHostId` so a later failover cannot
   * swap the tree underneath.
   */
  readonly latchOnFirstUse: (
    surfaceKey: string,
    resolvedHostId: string,
  ) => void;
  /**
   * On deregistration clear pins except those for window composers.
   * Keep pins while a host is offline because it may return.
   *
   * Every surface pinned to `hostId` is cleared, not just the caller's - the
   * host left the account for all of them at once. A window's composer keeps
   * its pin: new work must not move to another computer by itself, so its
   * chip says the picked one is unavailable until the person picks again.
   *
   * The CALLER owns the "is it really gone" question
   * ({@link surfacePinFleetMissing}); this is the write.
   */
  readonly clearPinsForHost: (hostId: string) => void;
  readonly resetForTests: () => void;
}

function persistedSelections(
  persistedState: unknown,
): Readonly<Partial<Record<string, string>>> {
  if (typeof persistedState !== "object" || persistedState === null) {
    return {};
  }
  if (!("selections" in persistedState)) return {};
  const selections = persistedState.selections;
  if (typeof selections !== "object" || selections === null) {
    return {};
  }
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(selections)) {
    if (key.length === 0) continue;
    if (typeof value !== "string" || value.length === 0) continue;
    next[key] = value;
  }
  return next;
}

type SurfaceSelectionMap = Readonly<Partial<Record<string, string>>>;

interface PersistedSurfaceSelections {
  readonly selections: SurfaceSelectionMap;
}

/**
 * A storage view that writes only the pins this instance CHANGED, as set and
 * delete operations against what is stored, instead of the whole map.
 *
 * Windows share one account record even when their keys differ. Writing a
 * whole stale map can erase another window's pin. Unpinning removes a key,
 * so a union can restore a pin another window cleared.
 *
 * So the rule is three-way, with this instance's PREVIOUS map as the base.
 * Only keys that CHANGED against that base are written - added, updated, or
 * dropped; everything else in this instance's map is stale hydrated state
 * about which it has no opinion, and storage stands. Same-key conflicts
 * resolve to the writer, which is correct because the writer is the window
 * that just acted. The storage applies the changes to its current record (on
 * the desktop, the main process's), so no read-then-write window exists.
 *
 * Ownership is deliberately not inferred from the key. Sidebar surfaces are
 * keyed by TAB id precisely so a tab keeps its pins when it moves windows, so
 * no key prefix identifies the window that owns it - the base map does.
 *
 * Reads are not merged and do not need to be: hydration reads the stored map
 * whole, which is already the union of every window's writes.
 */
function crossWindowSafeStorage(): PersistStorage<PersistedSurfaceSelections> {
  const inner = createJSONStorage<PersistedSurfaceSelections>(
    () => accountPreferenceStorage,
  );
  if (inner === undefined) {
    throw new Error("surface host selection store needs a JSON storage");
  }
  // This instance's last known map - the base of the three-way rule. Seeded
  // on hydration, advanced only once a browser write succeeds.
  let base: SurfaceSelectionMap = {};
  return {
    getItem: (name) => {
      const stored = inner.getItem(name);
      if (stored !== null && "then" in stored) {
        throw new Error("surface host selection storage must be synchronous");
      }
      base = { ...stored?.state.selections };
      return stored;
    },
    setItem: (name, value) => {
      const own = value.state.selections;
      if (desktopPreferencesBridged()) {
        const before = JSON.stringify({
          state: { selections: base },
          version: value.version,
        });
        base = { ...own };
        return withPreferenceBaseline(name, before, () =>
          inner.setItem(name, value),
        );
      }
      // Leave unchanged keys to storage, including deletions by other windows.
      const changes: PreferencePinChange[] = [];
      for (const surfaceKey of Object.keys(own)) {
        if (own[surfaceKey] !== base[surfaceKey]) {
          changes.push({ surfaceKey, hostId: own[surfaceKey] ?? null });
        }
      }
      for (const surfaceKey of Object.keys(base)) {
        if (!(surfaceKey in own)) changes.push({ surfaceKey, hostId: null });
      }
      if (changes.length === 0) return;
      const saved = accountPreferenceStorage.setPins({
        name,
        version: value.version ?? CURRENT_PERSIST_VERSION,
        changes,
      });
      if (saved) base = { ...own };
    },
    removeItem: (name) => {
      const result = inner.removeItem(name);
      base = {};
      return result;
    },
  };
}

// A repeat pick supersedes pending placement just like a changed pin.
// Notify only live observers, without rewriting the persisted selection.
const repeatPickListeners = new Set<(key: string) => void>();

export function subscribeSurfaceHostSelection(
  surfaceKey: string,
  onPick: () => void,
): () => void {
  const repeat = (key: string): void => {
    if (key === surfaceKey) onPick();
  };
  repeatPickListeners.add(repeat);
  const unsubscribe = useSurfaceHostSelectionStore.subscribe(
    (next, previous) => {
      if (next.selections[surfaceKey] !== previous.selections[surfaceKey])
        onPick();
    },
  );
  return () => {
    repeatPickListeners.delete(repeat);
    unsubscribe();
  };
}

/**
 * A Send, or a pick kept elsewhere than under `surfaceKey`, supersedes a
 * placement pending there just as a write of the pin does.
 */
export function announceSurfaceHostPick(surfaceKey: string): void {
  for (const listener of repeatPickListeners) listener(surfaceKey);
}

export const useSurfaceHostSelectionStore =
  create<SurfaceHostSelectionStoreState>()(
    persist(
      (set, get) => ({
        selections: {},
        setSelection: (surfaceKey, selection) => {
          useLandingPanelStore
            .getState()
            .dropTerminalRequestOnSelection(surfaceKey, selection);
          const current = get().selections;
          const existing = current[surfaceKey];
          if ((existing ?? null) === selection) {
            if (selection !== null) announceSurfaceHostPick(surfaceKey);
            // Run the browser diff even on a repeat after a failed write.
            // The same state object keeps store subscribers quiet.
            if (!desktopPreferencesBridged()) set(get());
            return;
          }
          if (selection === null) {
            const next = { ...current };
            delete next[surfaceKey];
            withPreferenceOperation(
              { kind: "pin-set", surfaceKey, hostId: null },
              () => set({ selections: next }),
            );
            return;
          }
          withPreferenceOperation(
            { kind: "pin-set", surfaceKey, hostId: selection },
            () => set({ selections: { ...current, [surfaceKey]: selection } }),
          );
        },
        migrateSelection: (fromKey, toKey) => {
          if (fromKey === toKey) return;
          const current = get().selections;
          const moving = current[fromKey];
          if (
            moving === undefined ||
            (desktopPreferencesBridged() && current[toKey] !== undefined)
          )
            return;
          const next = { ...current };
          delete next[fromKey];
          if (current[toKey] === undefined) next[toKey] = moving;
          withPreferenceOperation(
            { kind: "pin-move", fromKey, toKey, hostId: moving },
            () => set({ selections: next }),
          );
        },
        latchOnFirstUse: (surfaceKey, resolvedHostId) => {
          if (resolvedHostId.length === 0) return;
          const current = get().selections;
          if (current[surfaceKey] !== undefined) return;
          withPreferenceOperation(
            { kind: "pin-latch", surfaceKey, hostId: resolvedHostId },
            () =>
              set({ selections: { ...current, [surfaceKey]: resolvedHostId } }),
          );
        },
        clearPinsForHost: (hostId) => {
          if (hostId.length === 0) return;
          const current = get().selections;
          const next: Record<string, string> = {};
          let removed = false;
          for (const [surfaceKey, pinnedHostId] of Object.entries(current)) {
            if (pinnedHostId === undefined) continue;
            if (
              pinnedHostId === hostId &&
              !isWindowComposerSurfaceKey(surfaceKey)
            ) {
              removed = true;
              continue;
            }
            next[surfaceKey] = pinnedHostId;
          }
          // No-op writes would notify every subscribed surface on every fleet
          // publish, which is most of them, most of the time.
          if (!removed) return;
          withPreferenceOperation({ kind: "pin-prune", hostId }, () =>
            set({ selections: next }),
          );
        },
        resetForTests: () => {
          set({ selections: {} });
        },
      }),
      {
        ...basePersistOptions(surfaceHostSelectionKey(null)),
        storage: crossWindowSafeStorage(),
        merge: (persistedState, currentState) => ({
          ...currentState,
          selections: persistedSelections(persistedState),
        }),
        partialize: (state) => ({ selections: state.selections }),
      },
    ),
  );
