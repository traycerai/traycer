import { appLogger, describeLogError } from "@/lib/logger";
import {
  markBrowserCanvasHydrated,
  markBrowserCanvasHydrating,
  isBrowserCanvasHydrated,
} from "@/lib/tab-sync/browser-canvas-hydration";
import {
  configureTabRecoveryHistory,
  moveTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import {
  browserTabId,
  subscribeBrowserTabId,
} from "@/lib/browser-tab-identity";
import { isWebApp } from "@/lib/mobile-app";
import type { PersistOptions, StateStorage } from "zustand/middleware";
import {
  readLandingDraftView,
  restoreLandingDraftView,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { setTabsWindowStorage, useTabsStore } from "@/stores/tabs/store";
import { useCallback, useEffect, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  reconcileDraftsOfSavedLayout,
  useEpicCanvasStore,
  setEpicCanvasBrowserPersistenceStorage,
  setEpicCanvasBrowserPersistenceHydrating,
} from "@/stores/epics/canvas/store";
import {
  closeWindowRows,
  createCanvasBrowserStorage,
  deleteAccountRows,
  markWindowRowsUsed,
  openWindowRows,
  prepareWindowRows,
  readOpenWindowRows,
  startSavingWindowRows,
} from "@/stores/epics/canvas/canvas-browser-storage";
import { releaseChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { resetFind } from "@/stores/tile-find/tile-find-store";
import { toastFromRunnerErrorWithOptions } from "@/lib/runner-error-toast";
import {
  draftViewWindowKey,
  epicCanvasKey,
  epicCanvasWindowKey,
  tabsWindowKey,
} from "@/lib/persist";
import {
  useAuthIdentityTransition,
  type AuthIdentityTransition,
} from "@/hooks/auth/use-auth-identity-transition";
import { useWindowsBridge } from "@/providers/windows-bridge-context";

/**
 * Renderer-side bridge that retargets the persisted Epic canvas bucket
 * whenever the signed-in identity changes. The store itself stays global;
 * only the IndexedDB bucket is switched per user. On the website the bucket is
 * this browser tab's, and the tab strip is kept beside the canvas.
 */
export interface EpicCanvasPersistLifecycleBridgeProps {
  readonly children: ReactNode;
}

export function EpicCanvasPersistLifecycleBridge(
  props: EpicCanvasPersistLifecycleBridgeProps,
): ReactNode {
  const windowsBridge = useWindowsBridge();
  const status = useAuthStore((state) => state.status);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  // Only to name the pre-userId key for one-time adoption; NOT an identity.
  const legacyEmail = useAuthStore((state) => state.profile?.email ?? null);

  const onTransition = useCallback(
    (transition: AuthIdentityTransition) => {
      void configureTabRecoveryHistory(
        transition.kind === "signedOut" ? null : transition.userId,
      );
      if (windowsBridge !== null) return;
      void hydrateBrowserCanvas(transition, legacyEmail);
    },
    [windowsBridge, legacyEmail],
  );

  useAuthIdentityTransition(status, userId, onTransition);

  useEffect(() => {
    // This bridge mounts after HostRuntimeProvider awaits auth.start(). An
    // initially signed-out session emits no identity transition, but still
    // completes hydration. Do not treat a later held sign-in failure as logout.
    if (
      windowsBridge !== null ||
      status !== "signed-out" ||
      isBrowserCanvasHydrated() ||
      browserHydrationInProgress
    )
      return;
    void configureTabRecoveryHistory(null);
    markBrowserCanvasHydrated(null);
  }, [status, windowsBridge]);

  useEffect(() => {
    if (windowsBridge !== null || !isWebApp()) return;
    const unsubscribe = subscribeBrowserTabId(moveWindowToNewId);
    const unsubscribeDrafts = useLandingDraftStore.subscribe(saveDraftView);
    window.addEventListener("focus", noteWindowUsed);
    return () => {
      unsubscribe();
      unsubscribeDrafts();
      window.removeEventListener("focus", noteWindowUsed);
    };
  }, [windowsBridge]);

  return <>{props.children}</>;
}

/** This browser tab's draft view row, and its text as last saved. */
let draftView: {
  readonly name: string;
  readonly rows: StateStorage;
  saved: string | null;
} | null = null;

function saveDraftView(): void {
  if (draftView === null) return;
  const view = JSON.stringify(readLandingDraftView());
  const open = readOpenWindowRows();
  if (view === draftView.saved || open?.saving !== true) return;
  // The drafts leave the store with their account, before this window does.
  if (useAuthStore.getState().contextMetadata?.userId !== open.userId) return;
  draftView.saved = view;
  void draftView.rows.setItem(draftView.name, view);
}

/** Points the stores at the rows of this browser tab for `userId`. */
function bindWindowRows(userId: string): void {
  const windowId = browserTabId();
  const rows = openWindowRows(userId, windowId);
  setEpicCanvasBrowserPersistenceStorage(rows);
  setTabsWindowStorage(rows);
  useEpicCanvasStore.persist.setOptions({
    name: epicCanvasWindowKey(userId, windowId),
  });
  useTabsStore.persist.setOptions({ name: tabsWindowKey(userId, windowId) });
  draftView = {
    name: draftViewWindowKey(userId, windowId),
    rows,
    saved: null,
  };
}

/**
 * A duplicated tab has this tab's id, and this one took a new one. What is on
 * screen is the truth and is saved under the new id; the old rows stay with
 * the duplicate. While the saved rows are read there is nothing to keep, and
 * the new id reads its rows like any window. After a failed read the screen is
 * kept and still not saved; only the closed tabs go along.
 */
function moveWindowToNewId(): void {
  const open = readOpenWindowRows();
  if (browserHydrationInProgress) {
    if (open === null) return;
    const { userId } = open;
    void configureTabRecoveryHistory(userId);
    void hydrateBrowserCanvas({ kind: "userSwitched", userId }, null);
    return;
  }
  moveTabRecoveryHistory();
  if (open?.saving !== true) return;
  bindWindowRows(open.userId);
  startSavingWindowRows();
  saveWindowOnScreen();
  noteWindowUsed();
}

function noteWindowUsed(): void {
  void markWindowRowsUsed()
    .then((known) => {
      if (!known) saveWindowOnScreen();
    })
    .catch((error: unknown) => {
      appLogger.warn("[epic-canvas] window use was not saved", {
        error: describeLogError(error),
      });
    });
}

/** Every row in one task, so they are saved in one transaction. */
function saveWindowOnScreen(): void {
  saveStoreNow(useEpicCanvasStore.persist, useEpicCanvasStore.getState());
  saveStoreNow(useTabsStore.persist, useTabsStore.getState());
  if (draftView !== null) draftView.saved = null;
  saveDraftView();
}

function saveStoreNow<State, Saved>(
  persist: {
    readonly getOptions: () => Partial<PersistOptions<State, Saved>>;
  },
  state: State,
): void {
  const { name, partialize, storage, version } = persist.getOptions();
  if (name === undefined || partialize === undefined) return;
  void storage?.setItem(name, { state: partialize(state), version });
}

const SAVED_TABS_LIMIT_MS = 5000;
let browserHydrationGeneration = 0;
let browserHydrationInProgress = false;

async function hydrateBrowserCanvas(
  transition: AuthIdentityTransition,
  legacyEmail: string | null,
): Promise<void> {
  const generation = ++browserHydrationGeneration;
  browserHydrationInProgress = true;
  markBrowserCanvasHydrating();
  setEpicCanvasBrowserPersistenceHydrating(true);
  const web = isWebApp();
  const userId = transition.kind === "signedOut" ? null : transition.userId;
  try {
    if (transition.kind === "signedOut") {
      if (web) deleteRetiredAccountRows();
      else useEpicCanvasStore.persist.clearStorage();
    }
    if (web && userId !== null) {
      bindWindowRows(userId);
    } else {
      bindAccountCanvas(userId, legacyEmail);
    }
    // Do not expose the outgoing account while reading the incoming one, or
    // write this temporary empty state over its saved layout.
    resetFind();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
    if (web) useTabsStore.setState(useTabsStore.getInitialState());
    const restored = web
      ? answeredInTime(restoreWindow(userId, generation), generation)
      : readSaved(useEpicCanvasStore.persist, generation);
    if (!(await restored)) return;
    setEpicCanvasBrowserPersistenceHydrating(false);
  } catch (error) {
    if (generation !== browserHydrationGeneration) return;
    appLogger.warn("[epic-canvas] browser hydration failed", {
      error: describeLogError(error),
    });
    if (web) {
      // Half of the saved tabs is not a screen: show none of them.
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
      restoreLandingDraftView(null);
    }
    // Keep writes blocked so an unreadable saved layout cannot be replaced
    // by the empty screen. The app remains usable for reload or storage reset.
    // On the website it stays until closed: nothing else on screen says that
    // tab changes are not being saved.
    toastFromRunnerErrorWithOptions(
      error,
      "Saved tabs could not be restored. Reload to try again; tab changes will not be saved until then.",
      { duration: web ? Infinity : undefined },
    );
  } finally {
    if (generation === browserHydrationGeneration) {
      browserHydrationInProgress = false;
      markBrowserCanvasHydrated(userId);
    }
  }
}

/** Every read the first screen waits for. `false` when replaced. */
async function restoreWindow(
  userId: string | null,
  generation: number,
): Promise<boolean> {
  if (userId !== null)
    await prepareWindowRows(userId, browserTabId(), (windowId) =>
      releaseChatDrafts(userId, windowId),
    );
  if (generation !== browserHydrationGeneration) return false;
  // Starts immediately: Zustand cancels an earlier account's hydration even
  // if its database read completes later. The readiness signal is awaited.
  if (!(await readSaved(useEpicCanvasStore.persist, generation))) return false;
  return readSavedStrip(generation);
}

/** The routes wait for the saved tabs, so a stuck store must not hold them. */
async function answeredInTime(
  restore: Promise<boolean>,
  generation: number,
): Promise<boolean> {
  const limit = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    // A closed window refuses its late answers and saves nothing.
    if (generation === browserHydrationGeneration) closeWindowRows();
    limit.reject(new Error("Saved tab storage gave no answer."));
  }, SAVED_TABS_LIMIT_MS);
  try {
    return await Promise.race([restore, limit.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** Points the canvas at the one row of `userId`; the website has none signed out. */
function bindAccountCanvas(
  userId: string | null,
  legacyEmail: string | null,
): void {
  if (isWebApp()) {
    closeWindowRows();
    setTabsWindowStorage(null);
    draftView = null;
  }
  setEpicCanvasBrowserPersistenceStorage(
    createCanvasBrowserStorage(
      userId === null || legacyEmail === null
        ? null
        : epicCanvasKey(legacyEmail),
    ),
  );
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(userId) });
}

interface SavedStore {
  readonly setOptions: (options: {
    readonly onRehydrateStorage: () => (state: unknown, error: unknown) => void;
  }) => void;
  readonly rehydrate: () => Promise<void> | void;
  readonly hasHydrated: () => boolean;
}

/** `false` when a later hydration has replaced `generation`. */
async function readSaved(
  store: SavedStore,
  generation: number,
): Promise<boolean> {
  let failure: unknown;
  store.setOptions({
    onRehydrateStorage: () => (_state, error) => {
      failure = error;
    },
  });
  await store.rehydrate();
  if (generation !== browserHydrationGeneration) return false;
  if (!store.hasHydrated()) {
    throw failure instanceof Error
      ? failure
      : new Error("Saved tabs could not be restored.");
  }
  return true;
}

/** The canvas is read: its tasks and the open drafts are what the strip names. */
async function readSavedStrip(generation: number): Promise<boolean> {
  const view = await draftView?.rows.getItem(draftView.name);
  if (generation !== browserHydrationGeneration) return false;
  restoreLandingDraftView(JSON.parse(view ?? "null"));
  if (!(await readSaved(useTabsStore.persist, generation))) return false;
  startSavingWindowRows();
  reconcileDraftsOfSavedLayout();
  return true;
}

function deleteRetiredAccountRows(): void {
  const { namedRetirementAccountId } = useAuthStore.getState();
  if (namedRetirementAccountId === null) return;
  void Promise.all([
    releaseChatDrafts(namedRetirementAccountId, null),
    deleteAccountRows(namedRetirementAccountId),
  ]).catch((error: unknown) => {
    appLogger.warn("[epic-canvas] saved tabs were not deleted at sign-out", {
      error: describeLogError(error),
    });
  });
}
