import { toast } from "sonner";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import "fake-indexeddb/auto";
import type { UseNavigateResult } from "@tanstack/react-router";
import { isValidElement, useEffect } from "react";
import { openShellSettings } from "@/lib/commands/actions/open-shell-settings";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";
import {
  useSystemTabModalActions,
  type SystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import {
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { DesktopStateStore } from "../../../../desktop/src/electron-main/windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../../../desktop/src/electron-main/windows/per-window-state";
import type {
  PerWindowLandingDraft,
  PerWindowSnapshot,
} from "../../../../desktop/src/ipc-contracts/window-types";
import {
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { WindowsBridgeProvider } from "@/providers/windows-bridge-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { QueryClient } from "@tanstack/react-query";
import type { AppRouterContext } from "@/router";
import { Route as IndexRoute } from "@/routes/index";
import { DraftNewRoute } from "@/routes/draft-new-route-components";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  __resetNewTaskActionsForTesting,
  registerNewTaskTarget,
  startNewTask,
} from "@/components/task-bots/new-conversation-actions";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import {
  captureDesktopPendingBind,
  clearDesktopTabsPersistence,
  desktopLandingRoutePending,
  desktopPendingLandingStartAdmission,
  desktopRestoredRouteWaiting,
  desktopStartupNavigationObserved,
  flushDesktopTabsPersistence,
  hasPendingDesktopTabsWrite,
} from "@/stores/tabs/desktop-tabs-persistence";
import {
  EMPTY_LANDING_DRAFT_CONTENT,
  sameJsonContent,
} from "@/stores/home/landing-draft-content";
import {
  resetLandingDraftsForTests,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  setActiveDesktopPerWindowProjectionBridge,
  flushActiveDesktopPerWindowProjection,
} from "@/lib/windows/per-window-projection-debounce";
import {
  CANVAS_BROWSER_DB_NAME,
  drainCanvasBrowserStorage,
} from "@/stores/epics/canvas/canvas-browser-storage";
import {
  setEpicCanvasBrowserPersistenceHydrating,
  setEpicCanvasBrowserPersistenceStorage,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clear, createStore } from "idb-keyval";
import { worktreeStagingKeyString } from "@/stores/worktree/worktree-intent-staging-store";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  changeChatDraft,
  createChatDraft,
  readChatDraft,
  sweepClosedChatDrafts,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { z } from "zod";
import { tabItemId } from "@/stores/tabs/layout";
import type {
  DesktopAuthSessionSnapshot,
  DesktopJsonValue,
  DesktopOwnershipEntry,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
  DesktopPerWindowStateUpdateAcknowledgement,
  DesktopWindowSummary,
  DesktopWindowsBridge,
} from "@/lib/windows/types";

// Preference storage has module-scoped bridge state and no public unbind. The
// GUI test-file setup resets the module graph between files; keep this mount in
// its own file so its bridge lifetime cannot leak into the shared provider suite.
interface FakeWindowsBridgeHandle {
  readonly bridge: DesktopWindowsBridge;
  readonly perWindowUpdates: readonly DesktopPerWindowStatePatch[];
  readonly authSessionSets: readonly DesktopAuthSessionSnapshot[];
  emitPerWindowSnapshot(snapshot: DesktopPerWindowSnapshot): void;
}

function createDesktopWindowsBridge(): FakeWindowsBridgeHandle {
  const perWindowUpdates: DesktopPerWindowStatePatch[] = [];
  const authSessionSets: DesktopAuthSessionSnapshot[] = [];
  const windowsHandlers = new Set<
    (windows: readonly DesktopWindowSummary[]) => void
  >();
  const ownershipHandlers = new Set<
    (entries: readonly DesktopOwnershipEntry[]) => void
  >();
  const perWindowHandlers = new Set<
    (snapshot: DesktopPerWindowSnapshot) => void
  >();
  const authSessionHandlers = new Set<
    (snapshot: DesktopAuthSessionSnapshot) => void
  >();

  return {
    bridge: {
      windowId: "window-1",
      list: () => Promise.resolve([]),
      onChange: (handler) => {
        windowsHandlers.add(handler);
        return {
          dispose: () => {
            windowsHandlers.delete(handler);
          },
        };
      },
      requestNew: () => Promise.resolve(),
      requestFocus: () => Promise.resolve(),
      requestClose: () => Promise.resolve(),
      requestOpenEpicInNewWindow: () =>
        Promise.resolve({
          result: "moved" as const,
          windowId: "window-2",
        }),
      ownership: {
        snapshot: () => Promise.resolve([]),
        claim: () => Promise.resolve({ ok: true as const }),
        release: () => Promise.resolve(),
        onChange: (handler) => {
          ownershipHandlers.add(handler);
          return {
            dispose: () => {
              ownershipHandlers.delete(handler);
            },
          };
        },
      },
      perWindowState: {
        get: () =>
          Promise.resolve({
            epicTabs: [],
            activeTabId: null,
            canvasByTabId: {},
            landingDrafts: [],
            activeLandingDraftId: null,
          }),
        update: (patch) => {
          perWindowUpdates.push(patch);
          return Promise.resolve({
            capabilities: { schemaVersion: 0, features: [] },
            revision: perWindowUpdates.length,
          });
        },
        onChange: (handler) => {
          perWindowHandlers.add(handler);
          return {
            dispose: () => {
              perWindowHandlers.delete(handler);
            },
          };
        },
      },
      authSession: {
        get: () =>
          Promise.resolve({
            status: "signed-out" as const,
            token: null,
            profile: null,
            credentialVersion: 0,
          }),
        set: (snapshot) => {
          authSessionSets.push(snapshot);
          return Promise.resolve({
            outcome: "accepted" as const,
            credentialVersion: 0,
          });
        },
        onChange: (handler) => {
          authSessionHandlers.add(handler);
          return {
            dispose: () => {
              authSessionHandlers.delete(handler);
            },
          };
        },
      },
    },
    perWindowUpdates,
    authSessionSets,
    emitPerWindowSnapshot: (snapshot) => {
      perWindowHandlers.forEach((handler) => handler(snapshot));
    },
  };
}

function createBaseRunnerHost(): IRunnerHost {
  return createFakeRunnerHost({
    // The bridge provider hydrates its local-host state off this callback, so
    // (unlike the other renderer/bridge tests sharing this factory) it must
    // fire synchronously with "no local host" rather than staying a no-op.
    onLocalHostChange: (handler) => {
      handler(null);
      return { dispose: () => undefined };
    },
  });
}

function createRunnerHostWithWindows(value: unknown): IRunnerHost {
  return Object.assign(createBaseRunnerHost(), { windows: value });
}

function HydrationProbe() {
  const hasHydrated = useWindowsBridgeHydrated();
  return (
    <div data-testid="hydration-state">
      {hasHydrated ? "hydrated" : "pending"}
    </div>
  );
}

function landingDesktopContent(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  } satisfies DesktopJsonValue;
}

/** The real modal actions the modal host would hand to the app's callers. */
const modalActions: { current: SystemTabModalActions | null } = {
  current: null,
};
function ModalActionsProbe(): null {
  const actions = useSystemTabModalActions();
  useEffect(() => {
    modalActions.current = actions;
  });
  return null;
}

function neutralSettingsLayout(includeHistory: boolean) {
  const historyRef = { kind: "history" as const, id: "history" };
  const settingsRef = { kind: "settings" as const, id: "settings" };
  const settingsItemId = tabItemId(settingsRef);
  return {
    version: 2 as const,
    items: [
      { kind: "tab" as const, id: settingsItemId, ref: settingsRef },
      ...(includeHistory
        ? [{ kind: "tab" as const, id: tabItemId(historyRef), ref: historyRef }]
        : []),
    ],
    activationHistory: [],
    activeItemId: settingsItemId,
    systemTabs: {
      history: includeHistory
        ? { ...historyRef, name: "History", lastPath: "/epics" }
        : null,
      settings: {
        id: "settings",
        kind: "settings" as const,
        name: "Settings",
        lastPath: "/settings",
      },
    },
  };
}

interface PendingStartOptions {
  readonly idleDraftId?: string;
  readonly workingDraftId?: string;
  readonly holdAccountPreferenceInstall?: boolean;
  readonly holdBootstrapVerification?: boolean;
  readonly holdStartupRouteSettlement?: boolean;
  readonly seedNeutralSettingsBeforeBootstrap?: boolean;
  readonly initiallyReadable?: boolean;
  /** The saved window shows this draft's tab in one of its tasks. */
  readonly savedChatDraft?: ChatDraft;
}

const PENDING_START_ACCOUNT_ID = "synthetic-pending-start-account";
const CHAT_DRAFTS_DB_NAME = "traycer-chat-drafts";

type SavedTaskTabs = Pick<
  PerWindowSnapshot,
  "epicTabs" | "activeTabId" | "canvasByTabId"
>;

/** A task tab holding the draft's tile, as the desktop saves it for a window. */
function savedDraftTab(draft: ChatDraft): SavedTaskTabs {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(draft.epicId, "Task");
  canvas.openTileInTab(tabId, {
    type: "chat-draft",
    id: draft.id,
    instanceId: `instance-${draft.id}`,
    hostId: draft.hostId,
    name: "New thread",
  });
  const saved = z
    .json()
    .parse(useEpicCanvasStore.getState().canvasByTabId[tabId]);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  return {
    epicTabs: [{ id: tabId, epicId: draft.epicId, name: "Task" }],
    activeTabId: tabId,
    canvasByTabId: { [tabId]: saved },
  };
}

/** A draft of the signed-in account that this window made. */
async function saveWindowDraft(): Promise<ChatDraft> {
  const created = await createChatDraft(
    {
      userId: PENDING_START_ACCOUNT_ID,
      epicId: "synthetic-draft-task",
      hostId: "synthetic-draft-computer",
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  const saved = await changeChatDraft(created, (current) => ({
    ...current,
    windowId: "window-1",
  }));
  if (saved === undefined) throw new Error("Expected the saved draft");
  return saved;
}

/**
 * Starts a window whose account is not admitted yet, with one draft whose tab
 * is in the account's saved layout and one whose tab is closed.
 */
async function startUnadmittedWindowWithDrafts() {
  const open = await saveWindowDraft();
  const closed = await saveWindowDraft();
  const pending = await mountVerifiedPendingStart({
    holdAccountPreferenceInstall: true,
    savedChatDraft: open,
  });
  return { pending, open, closed };
}

/** What a mounted pending start is checked against. */
interface PendingStartFacts {
  readonly accountId: string;
  readonly legacyDraftId: string;
  readonly content: DesktopJsonValue;
  readonly writeAdmissionId: number;
}

/** The saved window's drafts: the legacy one, then the optional idle and working ones. */
function savedStartDrafts(
  oldDraft: PerWindowLandingDraft,
  options: PendingStartOptions,
): PerWindowLandingDraft[] {
  const drafts = [oldDraft];
  if (options.idleDraftId !== undefined)
    drafts.push({
      ...oldDraft,
      id: options.idleDraftId,
      content: landingDesktopContent("synthetic idle displaced draft"),
      lastTouchedAt: 2,
    });
  if (options.workingDraftId !== undefined)
    drafts.push({
      ...oldDraft,
      id: options.workingDraftId,
      content: {
        type: "doc",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              id: "synthetic-pending-file",
              hash: "synthetic-pending-hash",
              fileName: "pending.txt",
              mediaType: "text/plain",
              size: 1,
              uploadState: "pending",
            },
          },
        ],
      },
      lastTouchedAt: 3,
    });
  return drafts;
}

/** A readable index serves the legacy draft at bind; an unreadable one holds the route. */
function expectBoundProjection(
  perWindow: PerWindowState,
  readable: boolean,
  facts: PendingStartFacts,
): void {
  const projection = perWindow.landingProjection("window-1");
  expect(projection.landingAdmissionId).toBe(facts.writeAdmissionId);
  if (readable) {
    expect(projection.landingRoutePending).not.toBe(true);
    expect(
      projection.landingDrafts.find((draft) => draft.id === facts.legacyDraftId)
        ?.content,
    ).toEqual(facts.content);
    expect(projection.activeLandingDraftId).toBe(facts.legacyDraftId);
    expect(projection.activeRoute).toBe(`/draft/${facts.legacyDraftId}`);
  } else {
    expect(projection.landingRoutePending).toBe(true);
    expect(projection.landingDrafts).toEqual([]);
    expect(projection.activeLandingDraftId).toBeNull();
    expect(perWindow.holdsNoTabs("window-1")).toBe(true);
  }
}

/** Bind the account's preferences, holding their install when the case asks. */
async function bindStartAccount(
  main: DesktopStateTestMain,
  accountId: string,
  holdInstall: boolean,
): Promise<void> {
  if (holdInstall) main.bridge.holdNextLoad = true;
  preferenceStorage.bindAccountPreferences({ accountId, legacyEmail: null });
  if (holdInstall) {
    await act(() => main.bridge.waitForHeldLoadCount(1));
    expect(preferenceStorage.boundAccountPreferences()?.accountId).toBe(
      accountId,
    );
    expect(preferenceStorage.installedAccountPreferences()).toBeNull();
  } else {
    await waitFor(() => {
      expect(preferenceStorage.installedAccountPreferences()).toBe(accountId);
    });
  }
}

/** The held `/draft/new` loader leaves the window hydrated with its route waiting. */
function expectHeldStartupRoute(
  perWindow: PerWindowState,
  routerStatus: string,
  readable: boolean,
  facts: PendingStartFacts,
): void {
  const projection = perWindow.landingProjection("window-1");
  expect(routerStatus).toBe("pending");
  expect(screen.getByTestId("hydration-state").textContent).toBe("hydrated");
  expect(projection.landingAdmissionId).toBe(facts.writeAdmissionId);
  expect(desktopRestoredRouteWaiting()).toBe(true);
  expect(desktopLandingRoutePending()).toBe(!readable);
  if (readable) {
    expect(projection.landingRoutePending).not.toBe(true);
    expect(
      projection.landingDrafts.find((draft) => draft.id === facts.legacyDraftId)
        ?.content,
    ).toEqual(facts.content);
    expect(projection.activeLandingDraftId).toBe(facts.legacyDraftId);
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(facts.legacyDraftId);
  } else {
    expect(desktopPendingLandingStartAdmission()).toBe(facts.writeAdmissionId);
    expect(projection.landingRoutePending).toBe(true);
    expect(projection.landingDrafts).toEqual([]);
    expect(projection.activeLandingDraftId).toBeNull();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  }
}

/** The installed write admission is main's, for the bound account. */
function expectInstalledAdmission(
  main: DesktopStateTestMain,
  readable: boolean,
  facts: PendingStartFacts,
): void {
  if (!readable)
    expect(desktopPendingLandingStartAdmission()).toBe(facts.writeAdmissionId);
  const installed = preferenceStorage.desktopWriteAdmission();
  if (installed === null) throw new Error("Expected an installed admission");
  expect(installed.accountId).toBe(facts.accountId);
  expect(installed.writeAdmissionId ?? installed.admissionId).toBe(
    facts.writeAdmissionId,
  );
  expect(installed.clearRevision ?? 0).toBe(
    main.service.publishedClearRevision(),
  );
  expect(preferenceStorage.installedAccountPreferences()).toBe(facts.accountId);
}

/** The strip and draft store a settled start shows. */
function expectSettledStartLayout(
  options: PendingStartOptions,
  legacyDraftId: string,
): void {
  const readable = options.initiallyReadable === true;
  if (options.holdStartupRouteSettlement === true) return;
  if (readable)
    expect(useTabsStore.getState().stripOrder).toEqual(
      expect.arrayContaining([{ kind: "draft", id: legacyDraftId }]),
    );
  else
    expect(useTabsStore.getState().stripOrder).toEqual(
      options.seedNeutralSettingsBeforeBootstrap === true
        ? [{ kind: "settings", id: "settings" }]
        : [],
    );
  expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual(
    readable ? [legacyDraftId] : [],
  );
}

/** After Clear, one fresh empty task draft is selected; returns its route. */
function expectFreshDraftAfterClear(
  legacyDraftId: string,
  accountId: string,
): string {
  const { drafts, activeDraftId } = useLandingDraftStore.getState();
  expect(drafts.length).toBe(1);
  const [fresh] = drafts;
  expect(fresh.id !== legacyDraftId, "Fresh draft ID").toBe(true);
  expect(
    sameJsonContent(fresh.content, EMPTY_LANDING_DRAFT_CONTENT),
    "Empty editor document",
  ).toBe(true);
  expect(fresh.intro?.kind).toBe("task");
  expect(fresh.intro?.accountId === accountId, "Task owner").toBe(true);
  expect(activeDraftId === fresh.id, "New draft selected").toBe(true);
  return `/draft/${fresh.id}`;
}

/** Post-Clear history: the index replay, then /draft/new, then the fresh draft, all replacing. */
function expectPostClearHistory(
  afterNotices: ReadonlyArray<{
    readonly action: string;
    readonly pathname: string;
  }>,
  freshPath: string,
): void {
  const entry = afterNotices.findIndex(
    ({ pathname }) => pathname === "/draft/new",
  );
  expect(entry, "Post-Clear /draft/new redirect").toBeGreaterThan(0);
  const index = afterNotices[entry - 1];
  expect(index.pathname === "/", "Post-Clear index replay").toBe(true);
  expect(index.action).toBe("REPLACE");
  expect(afterNotices[entry]?.action).toBe("REPLACE");
  const opened = afterNotices.findIndex(
    ({ pathname }) => pathname === freshPath,
  );
  expect(opened, "New draft opened after /draft/new").toBeGreaterThan(entry);
  expect(afterNotices[opened]?.action).toBe("REPLACE");
}

async function mountVerifiedPendingStart(options: PendingStartOptions) {
  const accountId = PENDING_START_ACCOUNT_ID;
  const legacyDraftId = "legacy-route-held-for-index";
  const content = landingDesktopContent("synthetic held route content");
  let indexReadable = options.initiallyReadable === true;
  let holdProjectionNotices = false;
  let holdAdmissionNotices = false;
  let holdBootstrapVerification = options.holdBootstrapVerification === true;
  let releaseBootstrapVerification: (() => void) | null = null;
  const bootstrapVerificationStarted = Promise.withResolvers<void>();
  const bootstrapAcknowledged = Promise.withResolvers<void>();
  const bootstrapVerificationGate = new Promise<void>((resolve) => {
    releaseBootstrapVerification = resolve;
  });
  let releaseStartupRouteSettlement: (() => void) | null = null;
  const startupRouteIsPending = Promise.withResolvers<void>();
  const startupRouteGate = new Promise<void>((resolve) => {
    releaseStartupRouteSettlement = resolve;
  });
  let holdSettingsPersistence = false;
  const settingsPersistenceStarted = Promise.withResolvers<void>();
  let releaseSettingsPersistence: (() => void) | null = null;
  const settingsPersistenceGate = new Promise<void>((resolve) => {
    releaseSettingsPersistence = resolve;
  });
  const delayedAdmissions: Array<() => void> = [];
  const fs: DesktopStateFs = {
    ...nodeDesktopStateFs,
    readFile: async (path) => {
      if (!indexReadable && basename(path) === "import.json")
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      return nodeDesktopStateFs.readFile(path);
    },
  };
  const windowDirectory = await mkdtemp(
    join(tmpdir(), "traycer-window-start-test-"),
  );
  let main: DesktopStateTestMain;
  try {
    const session = new DesktopStateTestAuthSession();
    const verifiedSnapshot: VerifiedDesktopAuthSessionSnapshot = {
      status: "signed-in",
      token: "synthetic-verified-session-token",
      profile: {
        userId: accountId,
        userName: "Synthetic account",
        email: "synthetic-identity",
      },
      credentialVersion: 1,
      verified: true,
    };
    session.set(verifiedSnapshot);
    main = await DesktopStateTestMain.createWithSessionAndFs(session, fs);
  } catch (error) {
    await rm(windowDirectory, { recursive: true, force: true });
    throw error;
  }
  const queryClient = new QueryClient();
  const authBefore = useAuthStore.getState();
  const accountBindingBefore = preferenceStorage.boundAccountPreferences();
  let windowFile: DesktopStateStore | null = null;
  let stopAccounts: (() => void) | null = null;
  let stopClearFence: (() => void) | null = null;
  let stopWindowEvents: (() => void) | null = null;
  let stopTarget: (() => void) | null = null;
  let stopHistory: (() => void) | null = null;
  let releaseProjectionNotices: (() => void) | null = null;
  let disposed = false;

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    try {
      indexReadable = true;
      holdProjectionNotices = false;
      holdAdmissionNotices = false;
      releaseProjectionNotices?.();
      releaseBootstrapVerification?.();
      releaseStartupRouteSettlement?.();
      releaseSettingsPersistence?.();
      for (const held of [...main.bridge.heldLoads])
        main.bridge.releaseLoad(held.requestId);
      stopHistory?.();
      stopTarget?.();
      stopWindowEvents?.();
      stopAccounts?.();
      cleanup();
      queryClient.clear();
      __resetNewTaskActionsForTesting();
      __resetTabNavigationControllerForTesting();
      clearDesktopTabsPersistence();
      setActiveDesktopPerWindowProjectionBridge(null);
      setLandingDraftDesktopProjectionBridge(null);
      setEpicCanvasDesktopProjectionBridge(null);
      setDesktopEpicOwnershipBridge(null);
      preferenceStorage.bindAccountPreferences(accountBindingBefore);
      useAuthStore.setState(authBefore, true);
      for (const deliver of delayedAdmissions.splice(0)) deliver();
      main.bridge.holdCleared = false;
      main.bridge.releaseCleared();
      try {
        await main.service.recoverLegacy().catch(() => undefined);
        await main.service.flush();
        if (windowFile !== null) await windowFile.flush();
      } finally {
        stopClearFence?.();
        stopClearFence = null;
      }
    } finally {
      try {
        await main.close();
      } finally {
        await rm(windowDirectory, { recursive: true, force: true });
      }
    }
  };

  try {
    const file = new DesktopStateStore({
      filePath: join(windowDirectory, "desktop-windows.json"),
      logger: { warn: () => undefined, error: () => undefined },
    });
    windowFile = file;
    await file.load();
    const oldDraft = {
      id: legacyDraftId,
      content,
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: null,
      closed: false,
    };
    const { idleDraftId, workingDraftId } = options;
    const saved: PerWindowSnapshot = {
      revision: 1,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: savedStartDrafts(oldDraft, options),
      activeLandingDraftId: legacyDraftId,
      activeRoute: `/draft/${legacyDraftId}`,
      tabStripLayout: null,
    };
    await file.setWindowSnapshot("window-1", saved);
    await file.flush();
    stopClearFence = file.bindClearFence(main.service);
    if (options.initiallyReadable !== true)
      expect(main.service.unreadIndexRevision()).not.toBeNull();

    const perWindow = new PerWindowState(file);
    main.attachSavedLandingWindows(perWindow, file);
    stopAccounts = perWindow.followAccounts(main.admissions);
    const fake = createDesktopWindowsBridge();
    const updates: DesktopPerWindowStatePatch[] = [];
    const updateAcknowledgements: Array<{
      readonly patch: DesktopPerWindowStatePatch;
      readonly acknowledgement: DesktopPerWindowStateUpdateAcknowledgement;
    }> = [];
    const delayedProjections: DesktopPerWindowSnapshot[] = [];
    const deliveredProjectionNotices: DesktopPerWindowSnapshot[] = [];
    releaseProjectionNotices = () => {
      for (const snapshot of delayedProjections.splice(0)) {
        deliveredProjectionNotices.push(snapshot);
        fake.emitPerWindowSnapshot(snapshot);
      }
    };
    // Main's IPC update handler never echoes a window's own update back to it.
    let rendererUpdatesInFlight = 0;
    const onWindowChange = (change: PerWindowStateChange): void => {
      if (change.windowId !== "window-1") return;
      if (change.origin === "update" && rendererUpdatesInFlight > 0) return;
      if (holdProjectionNotices) delayedProjections.push(change.snapshot);
      else {
        deliveredProjectionNotices.push(change.snapshot);
        fake.emitPerWindowSnapshot(change.snapshot);
      }
    };
    perWindow.on("change", onWindowChange);
    stopWindowEvents = () => perWindow.off("change", onWindowChange);

    const rawOnAdmission = main.bridge.onAdmission.bind(main.bridge);
    main.bridge.onAdmission = (handler) =>
      rawOnAdmission((admission) => {
        if (holdAdmissionNotices)
          delayedAdmissions.push(() => handler(admission));
        else handler(admission);
      });

    const mainAdmission = main.admissions.current();
    expect(mainAdmission.accountId).toBe(accountId);
    expect(main.admissions.isVerified(accountId)).toBe(true);
    if (options.initiallyReadable !== true)
      expect(main.service.unreadIndexRevision()).not.toBeNull();
    const writeAdmissionId =
      mainAdmission.writeAdmissionId ?? mainAdmission.admissionId;
    const clearRevision = mainAdmission.clearRevision ?? 0;
    expect(clearRevision).toBe(main.service.publishedClearRevision());
    expect(
      main.admissions.bind(
        "window-1",
        mainAdmission.admissionId,
        accountId,
        clearRevision,
      ),
    ).toBe(true);
    expect(
      await perWindow.bindLandingAccount(
        "window-1",
        accountId,
        mainAdmission.admissionId,
      ),
    ).toBe(true);
    if (options.initiallyReadable === true) {
      await main.service.recoverLegacy();
      await main.service.flush();
      await file.flush();
    }
    const readable = options.initiallyReadable === true;
    const facts: PendingStartFacts = {
      accountId,
      legacyDraftId,
      content,
      writeAdmissionId,
    };
    expectBoundProjection(perWindow, readable, facts);
    // The account's own tabs, which only an admitted write gives the window.
    if (options.savedChatDraft !== undefined)
      await perWindow.update("window-1", {
        ...savedDraftTab(options.savedChatDraft),
        landingAdmissionId: writeAdmissionId,
      });

    await preferenceStorage.openDesktopPreferences(main.bridge);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: accountId,
        userName: "Synthetic account",
        email: "Synthetic identity",
      },
      contextMetadata: { userId: accountId, username: "Synthetic account" },
    });
    const holdInstall = options.holdAccountPreferenceInstall === true;
    await bindStartAccount(main, accountId, holdInstall);

    const capabilities = perWindow.capabilities();
    const desktopBridge: DesktopWindowsBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        capabilities: () => Promise.resolve(capabilities),
        get: () => Promise.resolve(perWindow.landingProjection("window-1")),
        update: async (patch) => {
          updates.push(patch);
          if (holdSettingsPersistence && patch.activeRoute === "/settings") {
            holdSettingsPersistence = false;
            settingsPersistenceStarted.resolve();
            await settingsPersistenceGate;
          }
          if (holdBootstrapVerification && Object.keys(patch).length === 0) {
            holdBootstrapVerification = false;
            bootstrapVerificationStarted.resolve();
            await bootstrapVerificationGate;
          }
          rendererUpdatesInFlight += 1;
          const answer = await perWindow
            .update("window-1", patch)
            .finally(() => {
              rendererUpdatesInFlight -= 1;
            });
          updateAcknowledgements.push({
            patch,
            acknowledgement: { ...answer, capabilities },
          });
          if (Object.keys(patch).length === 0) bootstrapAcknowledged.resolve();
          return { ...answer, capabilities };
        },
      },
    };
    const rootRoute = createRootRouteWithContext<AppRouterContext>()({
      validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
      beforeLoad: (_match) => {},
      component: () => (
        <>
          <TabNavigationRouteBridge />
          <ModalActionsProbe />
          <Outlet />
        </>
      ),
    });
    const indexBeforeLoad = IndexRoute.options.beforeLoad;
    if (indexBeforeLoad === undefined)
      throw new Error("Expected the index route to check for restored tabs");
    const indexRoute = createRoute({
      path: "/",
      getParentRoute: () => rootRoute,
      beforeLoad: indexBeforeLoad,
      component: () => <div data-testid="neutral-index" />,
    });
    const newRoute = createRoute({
      path: "/draft/new",
      getParentRoute: () => rootRoute,
      loader:
        options.holdStartupRouteSettlement === true
          ? async () => {
              startupRouteIsPending.resolve();
              await startupRouteGate;
            }
          : undefined,
      component: DraftNewRoute,
    });
    const openedDraftRoute = createRoute({
      path: "/draft/$draftId",
      getParentRoute: () => rootRoute,
      component: () => <div data-testid="opened-start-draft" />,
    });
    const settingsRoute = createRoute({
      path: "/settings",
      getParentRoute: () => rootRoute,
      component: () => <div data-testid="neutral-settings-route" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        indexRoute,
        newRoute,
        openedDraftRoute,
        settingsRoute,
      ]),
      history: createMemoryHistory({ initialEntries: ["/draft/new"] }),
      context: {
        queryClient,
        getAuthSnapshot: () => useAuthStore.getState(),
        getHostClient: () => null,
      },
    });
    if (options.seedNeutralSettingsBeforeBootstrap === true)
      tabCommandCoordinator.restoreHydratedLayout(neutralSettingsLayout(false));
    stopTarget = registerNewTaskTarget({ navigate: router.navigate });
    const historyEntries: Array<{
      readonly action: string;
      readonly pathname: string;
    }> = [];
    stopHistory = router.history.subscribe(({ action, location }) => {
      historyEntries.push({
        action: action.type,
        pathname: location.pathname,
      });
    });
    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(desktopBridge)}
      >
        <WindowsBridgeProvider>
          <HydrationProbe />
          <RouterProvider router={router} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    if (options.holdBootstrapVerification === true) {
      await act(() => bootstrapVerificationStarted.promise);
      expect(screen.getByTestId("hydration-state").textContent).toBe("pending");
      expect(desktopLandingRoutePending()).toBe(true);
    } else if (options.holdStartupRouteSettlement === true) {
      await act(() => startupRouteIsPending.promise);
      await waitFor(
        () => {
          expectHeldStartupRoute(
            perWindow,
            router.state.status,
            readable,
            facts,
          );
        },
        { timeout: 2000 },
      );
    } else {
      // Even the empty verification patch waits for a real window file write.
      await act(() => bootstrapAcknowledged.promise);
      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
        expect(tabNavigationController.hasHydrated()).toBe(true);
        expect(desktopLandingRoutePending()).toBe(!readable);
        if (!holdInstall)
          expect(screen.getByRole("button", { name: "New task" })).toBeTruthy();
      });
    }
    if (holdInstall)
      expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
    else expectInstalledAdmission(main, readable, facts);
    expect(router.state.location.pathname).toBe("/draft/new");
    expectSettledStartLayout(options, legacyDraftId);

    return {
      accountId,
      legacyDraftId,
      idleDraftId,
      workingDraftId,
      writeAdmissionId,
      main,
      windowFile: file,
      perWindow,
      updates,
      updateAcknowledgements,
      deliveredProjectionNotices,
      router,
      historyEntries,
      setHoldProjectionNotices: (held: boolean): void => {
        holdProjectionNotices = held;
        if (!held) releaseProjectionNotices?.();
      },
      setHoldSettingsPersistence: (held: boolean): void => {
        holdSettingsPersistence = held;
      },
      waitForSettingsPersistenceStarted: (): Promise<void> =>
        act(() => settingsPersistenceStarted.promise),
      releaseSettingsPersistence: (): void => {
        releaseSettingsPersistence?.();
      },
      setHoldAdmissionNotices: (held: boolean): void => {
        holdAdmissionNotices = held;
      },
      releaseAdmissionNotices: (): void => {
        for (const deliver of delayedAdmissions.splice(0)) deliver();
      },
      releaseBootstrapVerification: (): void => {
        releaseBootstrapVerification?.();
      },
      waitForStartupRoutePending: (): Promise<void> =>
        act(() => startupRouteIsPending.promise),
      releaseStartupRouteSettlement: (): void => {
        releaseStartupRouteSettlement?.();
      },
      releaseHeldAccountPreferences: (): void => {
        for (const held of [...main.bridge.heldLoads])
          main.bridge.releaseLoad(held.requestId);
      },
      setIndexReadable: (readable: boolean): void => {
        indexReadable = readable;
      },
      dispose,
    };
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }
}
describe("<WindowsBridgeProvider />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
  });

  afterEach(async () => {
    cleanup();
    restoreWindowWidth();
    vi.useRealTimers();
    // The browser canvas adapter keeps one IndexedDB connection for the
    // module's life: empty the database between tests rather than swapping it,
    // and stop routing saves into it before the store reset below queues one.
    setEpicCanvasBrowserPersistenceStorage(null);
    setEpicCanvasBrowserPersistenceHydrating(false);
    await drainCanvasBrowserStorage();
    await clear(createStore(CANVAS_BROWSER_DB_NAME, "canvases"));
    await clear(createStore(CHAT_DRAFTS_DB_NAME, "drafts"));
    useChatDrafts.setState(new Map(), true);
    setActiveDesktopPerWindowProjectionBridge(null);
    setLandingDraftDesktopProjectionBridge(null);
    setEpicCanvasDesktopProjectionBridge(null);
    setDesktopEpicOwnershipBridge(null);
    clearDesktopTabsPersistence();
    __resetNewTaskActionsForTesting();
    __resetTabNavigationControllerForTesting();
    resetStores();
    window.localStorage.clear();
  });

  it("lets the person retry a stalled account load on /draft/new without losing the requested text", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    const pending = await mountVerifiedPendingStart({
      holdAccountPreferenceInstall: true,
    });
    try {
      const text = "Keep this prompt";
      act(() => startNewTask({ replace: false, text }));
      const notice = () =>
        toast
          .getToasts()
          .find(
            (entry) =>
              "title" in entry &&
              entry.title === "Still waiting for your saved tabs.",
          );
      expect(notice()).toBeUndefined();
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      const shown = notice();
      if (!shown || !("action" in shown) || !isValidElement(shown.action))
        throw new Error("Missing saved tabs retry");
      render(shown.action);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByTestId("opened-start-draft");
      expect(notice()).toBeUndefined();
      const { activeDraftId } = useLandingDraftStore.getState();
      await act(async () => {
        pending.releaseHeldAccountPreferences();
        await pending.main.service.flush();
      });
      expect(useLandingDraftStore.getState().drafts).toContainEqual(
        expect.objectContaining({
          id: activeDraftId,
          content: landingDesktopContent(text),
        }),
      );
      expect(useLandingDraftStore.getState().activeDraftId).toBe(activeDraftId);
    } finally {
      vi.useRealTimers();
      await pending.dispose();
    }
  });

  it.each([undefined, "Start a task"])(
    "opens the requested new task once after the account binds (prefill %s)",
    async (text) => {
      const pending = await mountVerifiedPendingStart({
        holdAccountPreferenceInstall: true,
      });
      try {
        act(() =>
          startNewTask(
            text === undefined ? { replace: false } : { replace: false, text },
          ),
        );
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        await act(async () => {
          pending.releaseHeldAccountPreferences();
          await pending.main.service.flush();
        });
        await screen.findByTestId("opened-start-draft");
        const { activeDraftId, drafts } = useLandingDraftStore.getState();
        const content =
          text === undefined
            ? EMPTY_LANDING_DRAFT_CONTENT
            : landingDesktopContent(text);
        const created = drafts.filter(({ id }) => id !== pending.legacyDraftId);
        expect(created).toMatchObject([
          {
            id: activeDraftId,
            content,
            intro: { accountId: pending.accountId },
          },
        ]);
        expect(pending.router.state.location.pathname).toBe(
          `/draft/${activeDraftId}`,
        );
        await flushActiveDesktopPerWindowProjection();
        expect(
          pending.perWindow
            .landingProjection("window-1")
            .landingDrafts.find(({ id }) => id === activeDraftId),
        ).toMatchObject({ deviceOnly: { content } });
      } finally {
        await pending.dispose();
      }
    },
  );

  it("keeps every draft while the window still shows the neutral layout", async () => {
    const { pending, open, closed } = await startUnadmittedWindowWithDrafts();
    try {
      const swept = await saveWindowDraft();
      expect(preferenceStorage.installedAccountPreferences()).toBeNull();

      // Takes the steps of a sweep the start began behind it, so that one is
      // done before.
      await sweepClosedChatDrafts(
        PENDING_START_ACCOUNT_ID,
        new Set([open.id, closed.id]),
      );

      expect(
        await readChatDraft(PENDING_START_ACCOUNT_ID, swept.id),
      ).toBeUndefined();
      for (const draft of [open, closed])
        expect(
          await readChatDraft(PENDING_START_ACCOUNT_ID, draft.id),
        ).toBeDefined();
    } finally {
      pending.releaseHeldAccountPreferences();
      await pending.dispose();
    }
  });

  it("sweeps the closed draft once the account's tabs are applied", async () => {
    const { pending, open, closed } = await startUnadmittedWindowWithDrafts();
    const removed = Promise.withResolvers<void>();
    const stop = useChatDrafts.subscribe((drafts) => {
      if (!drafts.has(closed.id)) removed.resolve();
    });
    try {
      await act(async () => {
        pending.releaseHeldAccountPreferences();
        await removed.promise;
      });

      expect(
        await readChatDraft(PENDING_START_ACCOUNT_ID, closed.id),
      ).toBeUndefined();
      expect(
        await readChatDraft(PENDING_START_ACCOUNT_ID, open.id),
      ).toBeDefined();
    } finally {
      stop();
      await pending.dispose();
    }
  });

  it("projects a person's local close through the admitted provider and releases only its staging slot", async () => {
    const idleDraftId = "idle-displaced-draft";
    const workingDraftId = "working-displaced-draft";
    const pending = await mountVerifiedPendingStart({
      idleDraftId,
      workingDraftId,
    });
    const admission = pending.main.admissions.current();
    const clearRevision = admission.clearRevision ?? 0;
    const hostId = "synthetic-selected-computer";
    const intent = {
      entries: [
        {
          kind: "worktree" as const,
          workspacePath: "/synthetic/repository",
          isPrimary: true,
          repoIdentifier: null,
          branch: { type: "existing" as const, name: "synthetic-branch" },
          scripts: null,
        },
      ],
    };
    const slotFor = (draftId: string): string =>
      worktreeStagingKeyString({ surface: "landing", hostId, draftId });
    let stagingWriteNumber = 0;
    const stage = async (draftId: string): Promise<string> => {
      const slot = slotFor(draftId);
      const requestId = `stage-${draftId}-${++stagingWriteNumber}`;
      const result = await pending.main.bridge.setItem({
        requestId,
        id: {
          key: "traycer-gui-app:worktree-intent-staging",
          accountId: pending.accountId,
        },
        admissionId: admission.admissionId,
        clearRevision,
        edit: {
          version: 2,
          fields: [],
          operation: { kind: "staging-set", slot, intent },
        },
      });
      expect(result.requestId).toBe(requestId);
      return requestId;
    };
    const release = (draftId: string, requestId: string) => {
      const slot = slotFor(draftId);
      return pending.main.bridge.setItem({
        requestId,
        id: {
          key: "traycer-gui-app:worktree-intent-staging",
          accountId: pending.accountId,
        },
        admissionId: admission.admissionId,
        clearRevision,
        edit: {
          version: 2,
          fields: [],
          operation: {
            kind: "staging-release-observed",
            slot,
            expected: intent,
            expectedConsumeId: null,
          },
        },
      });
    };

    try {
      pending.main.setLandingSelection({
        contractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
        revision: 1,
        effectiveHostId: hostId,
        targetHostId: hostId,
        servingPeer: null,
        noPeerPresentation: null,
        leases: [],
      });
      const pinRequestId = "pin-landing-composer-for-staging-check";
      const pins = await pending.main.bridge.setPins({
        requestId: pinRequestId,
        id: {
          key: "traycer-gui-app:surface-host-selection",
          accountId: pending.accountId,
        },
        admissionId: admission.admissionId,
        version: 1,
        changes: [
          {
            surfaceKey: "composer\u001fwindow-1",
            hostId,
          },
        ],
        clearRevision,
      });
      expect(pins.requestId).toBe(pinRequestId);
      const stagedDrafts = [pending.legacyDraftId, idleDraftId, workingDraftId];
      const stageRequests = await Promise.all(
        stagedDrafts.map(async (draftId) => ({
          draftId,
          requestId: await stage(draftId),
        })),
      );

      expect(pending.main.admissions.isVerified(pending.accountId)).toBe(true);
      expect(pending.main.service.unreadIndexRevision()).not.toBeNull();
      pending.setIndexReadable(true);
      await act(async () => {
        await pending.main.service.recoverLegacy();
        await pending.main.service.flush();
        await pending.windowFile.flush();
        await flushActiveDesktopPerWindowProjection();
      });
      const durablePins = await pending.main.bridge.awaitDurable({
        requestId: pinRequestId,
      });
      expect(durablePins).toMatchObject({
        outcome: "durable",
        record: {
          value: {
            state: {
              selections: {
                ["composer\u001fwindow-1"]: hostId,
              },
            },
          },
        },
      });
      for (const { draftId, requestId } of stageRequests) {
        const durableStage = await pending.main.bridge.awaitDurable({
          requestId,
        });
        expect(durableStage).toMatchObject({
          outcome: "durable",
          record: {
            value: {
              state: {
                intentByKey: { [slotFor(draftId)]: intent },
              },
            },
          },
        });
      }
      await waitFor(() => {
        const drafts = useLandingDraftStore.getState().drafts;
        expect(
          drafts.find(({ id }) => id === idleDraftId)?.closedOnThisDevice,
        ).toBe(true);
        expect(
          drafts.find(({ id }) => id === pending.legacyDraftId)
            ?.closedOnThisDevice,
        ).not.toBe(true);
        expect(
          drafts.find(({ id }) => id === workingDraftId)?.closedOnThisDevice,
        ).toBe(true);
      });
      await pending.windowFile.flush();
      await pending.main.service.flush();

      expect(
        pending.perWindow.landingProjection("window-1").landingDrafts,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: idleDraftId,
            closed: false,
            closedOnThisDevice: true,
          }),
          expect.objectContaining({
            id: workingDraftId,
            closed: false,
          }),
        ]),
      );
      const pendingFileAttrs: unknown = expect.objectContaining({
        id: "synthetic-pending-file",
        uploadState: "pending",
      });
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === workingDraftId)?.content,
      ).toEqual(
        expect.objectContaining({
          type: "doc",
          content: [
            expect.objectContaining({
              type: "fileAttachment",
              attrs: pendingFileAttrs,
            }),
          ],
        }),
      );
      expect(
        pending.perWindow
          .landingProjection("window-1")
          .landingDrafts.find(({ id }) => id === workingDraftId)?.content,
      ).toEqual(
        expect.objectContaining({
          type: "doc",
          content: [
            expect.objectContaining({
              type: "fileAttachment",
              attrs: pendingFileAttrs,
            }),
          ],
        }),
      );
      expect(
        await release(idleDraftId, "release-displaced-local-close-slot"),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await release(pending.legacyDraftId, "keep-selected-open-slot"),
      ).toMatchObject({ outcome: "unchanged" });
      expect(
        await release(workingDraftId, "release-folded-working-slot"),
      ).toMatchObject({ outcome: "applied" });
      await pending.main.service.flush();

      act(() => useLandingDraftStore.getState().openDraft(idleDraftId));
      await act(async () => {
        await flushActiveDesktopPerWindowProjection();
      });
      const reopenedCloseAcknowledgement = pending.updateAcknowledgements.find(
        ({ patch }) =>
          patch.landingDraftEdits?.some(
            (edit) =>
              edit.kind === "set" &&
              edit.draftId === idleDraftId &&
              edit.fields.closedOnThisDevice === null,
          ) === true,
      )?.acknowledgement;
      expect(reopenedCloseAcknowledgement?.revision).toBeGreaterThan(0);
      expect(reopenedCloseAcknowledgement?.landingRejected).toBeUndefined();
      await pending.windowFile.flush();
      await pending.main.service.flush();
      await waitFor(() => {
        const drafts = useLandingDraftStore.getState().drafts;
        expect(
          drafts.find(({ id }) => id === idleDraftId)?.closedOnThisDevice,
        ).not.toBe(true);
        expect(
          drafts.find(({ id }) => id === pending.legacyDraftId)
            ?.closedOnThisDevice,
        ).not.toBe(true);
        expect(
          drafts.find(({ id }) => id === workingDraftId)?.closedOnThisDevice,
        ).toBe(true);
      });
      expect(
        pending.perWindow
          .landingProjection("window-1")
          .landingDrafts.find(({ id }) => id === idleDraftId)
          ?.closedOnThisDevice,
      ).not.toBe(true);
      expect(
        pending.perWindow
          .landingProjection("window-1")
          .landingDrafts.find(({ id }) => id === pending.legacyDraftId)
          ?.closedOnThisDevice,
      ).not.toBe(true);
      const reopenedStageRequestId = await stage(idleDraftId);
      await pending.main.service.flush();
      const durableReopenedStage = await pending.main.bridge.awaitDurable({
        requestId: reopenedStageRequestId,
      });
      expect(durableReopenedStage).toMatchObject({
        outcome: "durable",
        record: {
          value: {
            state: {
              intentByKey: { [slotFor(idleDraftId)]: intent },
            },
          },
        },
      });
      expect(
        await release(idleDraftId, "check-reopened-slot-before-close"),
      ).toMatchObject({ outcome: "unchanged" });
      act(() => useLandingDraftStore.getState().closeDraft(idleDraftId));
      await pending.main.service.flush();
      expect(
        await release(idleDraftId, "release-person-closed-slot"),
      ).toMatchObject({ outcome: "applied" });
      expect(
        await release(pending.legacyDraftId, "keep-front-slot-open"),
      ).toMatchObject({ outcome: "unchanged" });
    } finally {
      await pending.dispose();
    }
  });

  it("folds legacy ownerless drafts from main without a renderer close projection", async () => {
    const idleDraftId = "reentrant-idle-draft";
    const pending = await mountVerifiedPendingStart({ idleDraftId });
    try {
      pending.setIndexReadable(true);
      await act(async () => {
        await pending.main.service.recoverLegacy();
        await pending.main.service.flush();
        await pending.windowFile.flush();
      });
      await waitFor(() => {
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === idleDraftId)?.closedOnThisDevice,
        ).toBe(true);
      });
      const idleDraftCloseProjection: unknown = expect.arrayContaining([
        expect.objectContaining({
          kind: "set",
          draftId: idleDraftId,
          fields: { closedOnThisDevice: true },
        }),
      ]);
      expect(pending.updates).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            landingAdmissionId: pending.writeAdmissionId,
            landingDraftEdits: idleDraftCloseProjection,
          }),
        ]),
      );
      expect(
        pending.perWindow.landingProjection("window-1").landingDrafts,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: idleDraftId, closed: false }),
        ]),
      );
      expect(
        pending.perWindow
          .landingProjection("window-1")
          .landingDrafts.find(({ id }) => id === idleDraftId)
          ?.closedOnThisDevice,
      ).toBe(true);
    } finally {
      await pending.dispose();
    }
  });

  it.each(["incremental", "bootstrap"] as const)(
    "revokes a pre-install neutral-layout proof during %s hydration",
    async (phase) => {
      // The Settings tab these cases hold as the neutral layout is the
      // phone's; a wider window shows Settings as a modal.
      setWindowWidth(PHONE_WIDTH);
      const pending = await mountVerifiedPendingStart({
        holdAccountPreferenceInstall: true,
        holdBootstrapVerification: phase === "bootstrap",
        seedNeutralSettingsBeforeBootstrap: phase === "bootstrap",
      });
      let hydrationStarted = false;
      let accountLossTriggered = false;
      let hydratedLayoutChanges = 0;
      let tabStoreListenerDepth = 0;
      let nestedTabStoreNotification = false;
      let transactionDepthAtAccountLoss: number | null = null;
      const stopHydrationObservation = useTabsStore.subscribe(
        (state, previous) => {
          if (hydrationStarted && tabStoreListenerDepth > 0)
            nestedTabStoreNotification = true;
          tabStoreListenerDepth += 1;
          try {
            if (state !== previous) hydratedLayoutChanges += 1;
            if (
              hydrationStarted &&
              !accountLossTriggered &&
              state.systemTabs.settings?.lastPath === "/settings" &&
              state.systemTabs.history === null
            ) {
              accountLossTriggered = true;
              transactionDepthAtAccountLoss =
                tabCommandCoordinator.getLedger().suppressionDepth;
              useAuthStore.setState(useAuthStore.getInitialState(), true);
            }
          } finally {
            tabStoreListenerDepth -= 1;
          }
        },
      );
      try {
        expect(desktopRestoredRouteWaiting()).toBe(true);
        expect(preferenceStorage.boundAccountPreferences()?.accountId).toBe(
          pending.accountId,
        );
        expect(preferenceStorage.installedAccountPreferences()).toBeNull();
        expect(preferenceStorage.desktopWriteAdmission()?.accountId).toBe(
          pending.accountId,
        );
        expect(pending.main.admissions.isVerified(pending.accountId)).toBe(
          true,
        );
        const beforeNeutralNavigationSnapshot =
          pending.perWindow.landingProjection("window-1");
        expect(beforeNeutralNavigationSnapshot.activeRoute).not.toBe(
          "/settings",
        );

        await act(async () => {
          await pending.router.navigate({ to: "/settings" });
        });
        await waitFor(() => {
          expect(pending.router.state.location.pathname).toBe("/settings");
          expect(desktopStartupNavigationObserved()).toBe(true);
          expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
            "/settings",
          );
        });
        // Drain the untagged local write before the distinct main notice.
        // The bootstrap writer is not installed until verification returns.
        if (phase === "incremental" && hasPendingDesktopTabsWrite())
          await flushDesktopTabsPersistence();
        const pendingNeutralProof = captureDesktopPendingBind(
          beforeNeutralNavigationSnapshot,
        );
        expect(pendingNeutralProof.navigationId).not.toBeNull();
        expect(
          pendingNeutralProof.neutralLayout?.systemTabs.history,
        ).toBeNull();
        const layoutChangesBeforeHydration = hydratedLayoutChanges;
        if (phase === "incremental") hydrationStarted = true;
        const noticeStartIndex = pending.deliveredProjectionNotices.length;
        // Only the authoritative layout includes History. It was written under
        // the account that is then lost, so the window never installs it.
        const neutralLayout = neutralSettingsLayout(true);
        const localLayout = neutralSettingsLayout(false);
        pending.setHoldProjectionNotices(true);
        const neutralUpdate = await pending.perWindow.update("window-1", {
          activeRoute: "/settings",
          tabStripLayout: neutralLayout,
          landingAdmissionId: pending.writeAdmissionId,
        });
        expect(neutralUpdate.landingRejected).toBeUndefined();
        expect(neutralUpdate.revision).toBeGreaterThan(
          beforeNeutralNavigationSnapshot.revision ?? 0,
        );
        await pending.windowFile.flush();
        const persistedSettingsSnapshot =
          pending.perWindow.landingProjection("window-1");
        expect(persistedSettingsSnapshot).toMatchObject({
          activeRoute: "/settings",
          landingAdmissionId: pending.writeAdmissionId,
          tabStripLayout: neutralLayout,
        });
        expect(persistedSettingsSnapshot.tabStripLayout).not.toEqual(
          beforeNeutralNavigationSnapshot.tabStripLayout,
        );
        const persistedNeutralProof = captureDesktopPendingBind(
          persistedSettingsSnapshot,
        );
        expect(persistedNeutralProof.navigationId).toBe(
          pendingNeutralProof.navigationId,
        );
        expect(
          persistedNeutralProof.neutralLayout?.systemTabs.history,
        ).toBeNull();
        expect(preferenceStorage.installedAccountPreferences()).toBeNull();
        if (phase === "bootstrap") {
          hydrationStarted = true;
          pending.releaseBootstrapVerification();
        }
        const stripWritesBeforeLoss = pending.updates.filter(
          (patch) => "tabStripLayout" in patch,
        ).length;
        pending.setHoldProjectionNotices(false);
        expect(
          pending.deliveredProjectionNotices
            .slice(noticeStartIndex)
            .map((notice) => ({
              revision: notice.revision,
              landingAdmissionId: notice.landingAdmissionId,
              activeRoute: notice.activeRoute,
              tabStripLayout: notice.tabStripLayout,
            })),
        ).toContainEqual({
          revision: persistedSettingsSnapshot.revision,
          landingAdmissionId: pending.writeAdmissionId,
          activeRoute: "/settings",
          tabStripLayout: persistedSettingsSnapshot.tabStripLayout,
        });
        expect(preferenceStorage.installedAccountPreferences()).toBeNull();

        await waitFor(() => {
          expect(accountLossTriggered).toBe(true);
          expect(pending.router.state.location.pathname).toBe("/settings");
          // The lost account's layout never comes back on either path.
          expect(useTabsStore.getState().systemTabs.history).toBeNull();
          if (phase === "bootstrap") {
            expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
              "/settings",
            );
            expect(useTabsStore.getState().items).toEqual(localLayout.items);
            expect(useTabsStore.getState().activeItemId).toBe(
              localLayout.activeItemId,
            );
          }
          expect(useLandingDraftStore.getState().drafts).toEqual([]);
          expect(desktopPendingLandingStartAdmission()).toBeNull();
          if (phase === "bootstrap")
            expect(tabNavigationController.hasHydrated()).toBe(true);
        });
        expect(hydratedLayoutChanges).toBeGreaterThan(
          layoutChangesBeforeHydration,
        );
        // The loss leaves only a declined write: no strip write leaves the window.
        expect(
          pending.updates.filter((patch) => "tabStripLayout" in patch),
        ).toHaveLength(stripWritesBeforeLoss);
        expect(transactionDepthAtAccountLoss).toBe(1);
        expect(tabCommandCoordinator.getLedger().suppressionDepth).toBe(0);
        expect(nestedTabStoreNotification).toBe(false);
        const afterLossSnapshot =
          pending.perWindow.landingProjection("window-1");
        expect(afterLossSnapshot.activeRoute).toBe("/settings");
        expect(afterLossSnapshot.tabStripLayout).toEqual(
          persistedSettingsSnapshot.tabStripLayout,
        );
        const revokedNeutralProof =
          captureDesktopPendingBind(afterLossSnapshot);
        expect(revokedNeutralProof.navigationId).toBeNull();
        expect(revokedNeutralProof.neutralLayout).toBeNull();
        const anyDraftClosed: unknown = expect.arrayContaining([
          expect.objectContaining({
            kind: "set",
            fields: { closedOnThisDevice: true },
          }),
        ]);
        expect(pending.updates).not.toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              landingAdmissionId: pending.writeAdmissionId,
              landingDraftEdits: anyDraftClosed,
            }),
          ]),
        );
        expect(pending.main.service.unreadIndexRevision()).not.toBeNull();
        expect(afterLossSnapshot.landingDrafts).toEqual([]);
        expect(afterLossSnapshot.landingRoutePending).toBe(true);
      } finally {
        stopHydrationObservation();
        pending.releaseBootstrapVerification();
        pending.releaseHeldAccountPreferences();
        await pending.dispose();
      }
    },
  );

  it.each([
    "normal startup offer",
    "same-token view renewal",
    "accepted Clear",
    "accepted Clear with New task",
  ] as const)(
    "consumes the ready saved-draft route safely after router settlement: %s",
    async (scenario) => {
      const cleared =
        scenario === "accepted Clear" ||
        scenario === "accepted Clear with New task";
      const pending = await mountVerifiedPendingStart({
        holdStartupRouteSettlement: true,
        initiallyReadable: true,
      });
      try {
        await pending.waitForStartupRoutePending();
        expect(pending.router.state.status).toBe("pending");
        const initialClearRevision =
          preferenceStorage.currentDesktopClearRevision();
        expect(initialClearRevision).not.toBeNull();
        const admittedOffer = pending.perWindow.landingProjection("window-1");
        expect(admittedOffer).toMatchObject({
          landingAdmissionId: pending.writeAdmissionId,
          activeLandingDraftId: pending.legacyDraftId,
          activeRoute: `/draft/${pending.legacyDraftId}`,
          landingDrafts: [
            expect.objectContaining({ id: pending.legacyDraftId }),
          ],
        });
        expect(admittedOffer.landingRoutePending).not.toBe(true);
        const cachedAdmission = preferenceStorage.desktopWriteAdmission();
        if (cachedAdmission === null)
          throw new Error("Expected a cached write admission");
        expect(cachedAdmission.accountId).toBe(pending.accountId);
        expect(
          cachedAdmission.writeAdmissionId ?? cachedAdmission.admissionId,
        ).toBe(pending.writeAdmissionId);
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([pending.legacyDraftId]);
        expect(useLandingDraftStore.getState().activeDraftId).toBe(
          pending.legacyDraftId,
        );
        expect(desktopRestoredRouteWaiting()).toBe(true);
        expect(desktopLandingRoutePending()).toBe(false);
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        const historyAtParkedOffer = [...pending.historyEntries];

        if (scenario === "same-token view renewal") {
          const writeAdmissionBefore =
            cachedAdmission.writeAdmissionId ?? cachedAdmission.admissionId;
          pending.setHoldAdmissionNotices(true);
          pending.setHoldProjectionNotices(true);
          pending.main.admissions.renewAccountView();
          expect(pending.main.admissions.current().accountId).toBe(
            pending.accountId,
          );
          expect(pending.main.admissions.current().admissionId).toBeGreaterThan(
            cachedAdmission.admissionId,
          );
          expect(
            pending.main.admissions.current().writeAdmissionId ??
              pending.main.admissions.current().admissionId,
          ).toBe(writeAdmissionBefore);
          expect(preferenceStorage.desktopWriteAdmission()).toEqual(
            cachedAdmission,
          );
        } else if (cleared) {
          pending.main.bridge.holdCleared = true;
          pending.setHoldAdmissionNotices(true);
          pending.setHoldProjectionNotices(true);
          const sibling = pending.main.openWindow("window-clear-sibling");
          const clear = await sibling.clear({
            requestId: "accept-clear-before-route-consumption",
          });
          expect(clear.revision).toBeGreaterThan(initialClearRevision ?? -1);
          expect(pending.main.bridge.currentClearRevision()).toBe(
            clear.revision,
          );
          expect(preferenceStorage.desktopWriteAdmission()).toEqual(
            cachedAdmission,
          );
          expect(pending.main.bridge.clearedEventRevision).toBe(clear.revision);
          expect(
            pending.perWindow.landingProjection("window-1").landingDrafts,
          ).toEqual([]);
          expect(pending.historyEntries).toEqual(historyAtParkedOffer);
        }

        expect(pending.historyEntries).toEqual(historyAtParkedOffer);
        expect(desktopRestoredRouteWaiting()).toBe(true);
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([pending.legacyDraftId]);
        pending.releaseStartupRouteSettlement();
        await waitFor(() => {
          expect(tabNavigationController.hasHydrated()).toBe(true);
          expect(screen.getByTestId("hydration-state").textContent).toBe(
            "hydrated",
          );
          expect(pending.router.state.status).toBe("idle");
          expect(desktopRestoredRouteWaiting()).toBe(false);
          if (cleared) expect(screen.getByTestId("neutral-index")).toBeTruthy();
          else
            expect(pending.router.state.location.pathname).toBe(
              `/draft/${pending.legacyDraftId}`,
            );
        });
        if (cleared) {
          const beforeNotices = pending.historyEntries.length;
          const offerHistory = pending.historyEntries.slice(
            historyAtParkedOffer.length,
            beforeNotices,
          );
          expect(offerHistory.length).toBeGreaterThan(0);
          expect(
            offerHistory.every(
              ({ action, pathname }) =>
                action === "REPLACE" && pathname === "/",
            ),
            "Only the neutral index replaced the parked offer",
          ).toBe(true);
          const cached = useLandingDraftStore.getState().drafts;
          expect(cached.length).toBe(1);
          expect(
            cached[0]?.id === pending.legacyDraftId,
            "Saved row still cached before notices",
          ).toBe(true);
          const legacyPath = `/draft/${pending.legacyDraftId}`;
          pending.main.bridge.holdNextLoad = true;
          pending.main.bridge.holdCleared = false;
          pending.main.bridge.releaseCleared();
          pending.setHoldAdmissionNotices(false);
          pending.releaseAdmissionNotices();
          pending.setHoldProjectionNotices(false);
          await act(() => pending.main.bridge.waitForHeldLoadCount(1));
          expect(useLandingDraftStore.getState().drafts).toEqual([]);
          if (scenario === "accepted Clear with New task") {
            act(() => startNewTask({ replace: true }));
            expect(useLandingDraftStore.getState().drafts).toEqual([]);
          }
          // Electron binds the window before returning the account load.
          await act(async () => {
            expect(
              await pending.perWindow.bindLandingAccount(
                "window-1",
                pending.accountId,
                pending.main.admissions.current().admissionId,
              ),
            ).toBe(true);
            pending.releaseHeldAccountPreferences();
            await pending.main.service.flush();
            await pending.windowFile.flush();
          });
          // Once Clear removes the last tab, the index redirects to a new task.
          await waitFor(() => {
            expect(
              pending.historyEntries
                .slice(historyAtParkedOffer.length)
                .some(({ pathname }) => pathname === legacyPath),
              "Visited the cleared draft",
            ).toBe(false);
            expect(pending.router.state.status).toBe("idle");
            expect(screen.getByTestId("opened-start-draft")).toBeTruthy();
          });

          const freshPath = expectFreshDraftAfterClear(
            pending.legacyDraftId,
            pending.accountId,
          );
          expect(
            pending.router.state.location.pathname === freshPath,
            "The router settled on the new draft",
          ).toBe(true);
          expectPostClearHistory(
            pending.historyEntries.slice(beforeNotices),
            freshPath,
          );
          const id = freshPath.slice("/draft/".length);
          const content = landingDesktopContent("First edit after Clear");
          act(() =>
            useLandingDraftStore.getState().setDraftContent(id, content, null),
          );
          await flushActiveDesktopPerWindowProjection();
          await flushDesktopTabsPersistence();
          expect(pending.perWindow.landingProjection("window-1")).toMatchObject(
            {
              activeLandingDraftId: id,
              activeRoute: freshPath,
              landingDrafts: [{ id, deviceOnly: { content } }],
            },
          );
        }
      } finally {
        pending.main.bridge.holdCleared = false;
        pending.main.bridge.releaseCleared();
        pending.setHoldAdmissionNotices(false);
        pending.releaseAdmissionNotices();
        pending.setHoldProjectionNotices(false);
        pending.releaseStartupRouteSettlement();
        await pending.dispose();
      }
    },
  );

  it("wakes a held startup placeholder when the eligible late row arrives", async () => {
    const pending = await mountVerifiedPendingStart({
      holdStartupRouteSettlement: true,
    });
    const initialHistoryLength = pending.historyEntries.length;
    const historyAtPendingStart = [...pending.historyEntries];
    try {
      await pending.waitForStartupRoutePending();
      expect(pending.router.state.status).toBe("pending");
      expect(desktopLandingRoutePending()).toBe(true);
      expect(desktopPendingLandingStartAdmission()).toBe(
        pending.writeAdmissionId,
      );
      expect(pending.router.state.location.pathname).toBe("/draft/new");
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(useTabsStore.getState().stripOrder).toEqual([]);
      expect(pending.main.admissions.isVerified(pending.accountId)).toBe(true);

      pending.setIndexReadable(true);
      await act(async () => {
        await pending.main.service.recoverLegacy();
        await pending.main.service.flush();
        await pending.windowFile.flush();
      });
      await waitFor(() => {
        expect(
          pending.perWindow
            .landingProjection("window-1")
            .landingDrafts.map(({ id }) => id),
        ).toEqual([pending.legacyDraftId]);
        expect(pending.router.state.status).toBe("pending");
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        expect(
          pending.perWindow.landingProjection("window-1").landingRoutePending,
        ).not.toBe(true);
        expect(
          pending.perWindow.landingProjection("window-1").activeLandingDraftId,
        ).toBe(pending.legacyDraftId);
      });
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
      const rendererAdmission = preferenceStorage.desktopWriteAdmission();
      expect(rendererAdmission?.accountId).toBe(pending.accountId);
      expect(
        rendererAdmission?.writeAdmissionId ?? rendererAdmission?.admissionId,
      ).toBe(pending.writeAdmissionId);
      expect(desktopLandingRoutePending()).toBe(false);
      expect(desktopRestoredRouteWaiting()).toBe(true);
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual([pending.legacyDraftId]);
      expect(pending.historyEntries).toEqual(historyAtPendingStart);
      pending.releaseStartupRouteSettlement();
      await waitFor(() => {
        expect(tabNavigationController.hasHydrated()).toBe(true);
        expect(pending.router.state.status).toBe("idle");
        expect(pending.router.state.location.pathname).toBe(
          `/draft/${pending.legacyDraftId}`,
        );
        expect(useLandingDraftStore.getState().activeDraftId).toBe(
          pending.legacyDraftId,
        );
        expect(
          useLandingDraftStore.getState().drafts.map(({ id }) => id),
        ).toEqual([pending.legacyDraftId]);
      });
      expect(desktopStartupNavigationObserved()).toBe(false);
      expect(
        pending.historyEntries
          .slice(initialHistoryLength)
          .find(
            ({ pathname }) => pathname === `/draft/${pending.legacyDraftId}`,
          ),
      ).toEqual({
        action: "REPLACE",
        pathname: `/draft/${pending.legacyDraftId}`,
      });
    } finally {
      pending.releaseStartupRouteSettlement();
      await pending.dispose();
    }
  });

  it("keeps ordinary navigation after a held startup placeholder when the late row arrives", async () => {
    // `/settings` is the phone's Settings page; a wider window turns it into
    // the modal over the page beneath.
    setWindowWidth(PHONE_WIDTH);
    const pending = await mountVerifiedPendingStart({});
    try {
      expect(pending.router.state.status).toBe("idle");
      expect(desktopPendingLandingStartAdmission()).toBe(
        pending.writeAdmissionId,
      );
      expect(pending.main.service.unreadIndexRevision()).not.toBeNull();
      const rendererAdmission = preferenceStorage.desktopWriteAdmission();
      expect(rendererAdmission?.accountId).toBe(pending.accountId);
      expect(
        rendererAdmission?.writeAdmissionId ?? rendererAdmission?.admissionId,
      ).toBe(pending.writeAdmissionId);
      pending.setHoldSettingsPersistence(true);
      await act(async () => {
        await pending.router.navigate({ to: "/settings", replace: false });
      });
      await waitFor(() => {
        expect(pending.router.state.status).toBe("idle");
        expect(pending.router.state.location.pathname).toBe("/settings");
        expect(desktopStartupNavigationObserved()).toBe(true);
      });
      expect(pending.historyEntries.at(-1)).toEqual({
        action: "PUSH",
        pathname: "/settings",
      });
      await pending.waitForSettingsPersistenceStarted();
      const historyAtSettings = [...pending.historyEntries];

      pending.setIndexReadable(true);
      await act(async () => {
        await pending.main.service.recoverLegacy();
        await pending.main.service.flush();
        await pending.windowFile.flush();
      });
      await waitFor(() => {
        expect(
          pending.perWindow
            .landingProjection("window-1")
            .landingDrafts.map(({ id }) => id),
        ).toEqual([pending.legacyDraftId]);
        expect(pending.perWindow.landingProjection("window-1")).toMatchObject({
          landingAdmissionId: pending.writeAdmissionId,
          activeRoute: `/draft/${pending.legacyDraftId}`,
          activeLandingDraftId: pending.legacyDraftId,
        });
        expect(desktopRestoredRouteWaiting()).toBe(false);
        expect(tabNavigationController.hasHydrated()).toBe(true);
        expect(pending.router.state.status).toBe("idle");
        expect(pending.router.state.location.pathname).toBe("/settings");
        expect(pending.historyEntries).toEqual(historyAtSettings);
      });
      expect(
        useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual([pending.legacyDraftId]);
      expect(desktopStartupNavigationObserved()).toBe(true);
      pending.releaseSettingsPersistence();
      await waitFor(() => {
        expect(
          pending.updateAcknowledgements.some(
            ({ patch, acknowledgement }) =>
              patch.activeRoute === "/settings" &&
              patch.landingAdmissionId === pending.writeAdmissionId &&
              acknowledgement.landingRejected === undefined,
          ),
        ).toBe(true);
        expect(
          pending.perWindow.landingProjection("window-1").activeRoute,
        ).toBe("/settings");
      });
      expect(pending.historyEntries).toEqual(historyAtSettings);
    } finally {
      pending.releaseSettingsPersistence();
      await pending.dispose();
    }
  });

  it.each([
    {
      opener: "openShellSettings",
      section: "general",
      open: (navigate: UseNavigateResult<string>): void => {
        openShellSettings(navigate, undefined);
      },
    },
    {
      opener: "the modal actions' openSettings",
      section: "host",
      open: (): void => {
        modalActions.current?.openSettings({
          section: "diagnostics",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        });
      },
    },
  ] as const)(
    "keeps Settings open on its section over the draft a held startup placeholder resolves to ($opener)",
    async ({ section, open }) => {
      publishModalApi();
      const pending = await mountVerifiedPendingStart({});
      try {
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        await waitFor(() => expect(modalActions.current).not.toBeNull());

        act(() => {
          open(pending.router.navigate);
        });
        await waitFor(() => {
          expect(pending.router.state.location.search).toMatchObject({
            settingsOverlay: true,
          });
        });

        pending.setIndexReadable(true);
        await act(async () => {
          await pending.main.service.recoverLegacy();
          await pending.main.service.flush();
          await pending.windowFile.flush();
        });

        await waitFor(() => {
          expect(pending.router.state.location.pathname).toBe(
            `/draft/${pending.legacyDraftId}`,
          );
        });
        expect(pending.router.state.location.search).toMatchObject({
          settingsOverlay: true,
        });
        expect(useSettingsSectionStore.getState().section).toBe(section);
        if (section === "host") {
          expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
            section: "host",
            tab: "diagnostics",
          });
        }
      } finally {
        clearModalApi();
        useSettingsSectionStore.setState({ section: null });
        useSettingsOpenIntentStore.setState({ intent: null });
        modalActions.current = null;
        await pending.dispose();
      }
    },
  );

  it("keeps the History modal open over the draft a held startup placeholder resolves to", async () => {
    publishModalApi();
    const pending = await mountVerifiedPendingStart({});
    try {
      expect(pending.router.state.location.pathname).toBe("/draft/new");
      await waitFor(() => expect(modalActions.current).not.toBeNull());

      await act(async () => {
        modalActions.current?.openHistory();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(pending.router.state.location.search).toMatchObject({
          historyOverlay: true,
        });
      });

      pending.setIndexReadable(true);
      await act(async () => {
        await pending.main.service.recoverLegacy();
        await pending.main.service.flush();
        await pending.windowFile.flush();
      });

      await waitFor(() => {
        expect(pending.router.state.location.pathname).toBe(
          `/draft/${pending.legacyDraftId}`,
        );
      });
      expect(pending.router.state.location.search).toMatchObject({
        historyOverlay: true,
      });
    } finally {
      clearModalApi();
      modalActions.current = null;
      await pending.dispose();
    }
  });

  it.each([
    "explicit New task",
    "accepted Clear before renderer notice",
  ] as const)(
    "keeps a verified pending Start actionable through %s",
    async (scenario) => {
      const pending = await mountVerifiedPendingStart({});
      const initialClearRevision =
        preferenceStorage.currentDesktopClearRevision();
      const initialHistoryLength = pending.historyEntries.length;
      try {
        expect(desktopLandingRoutePending()).toBe(true);
        expect(desktopPendingLandingStartAdmission()).toBe(
          pending.writeAdmissionId,
        );
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(useTabsStore.getState().stripOrder).toEqual([]);

        if (scenario === "explicit New task") {
          const revisionBeforeStart =
            pending.perWindow.landingProjection("window-1").revision ?? 0;
          fireEvent.click(screen.getByRole("button", { name: "New task" }));
          await waitFor(() => {
            expect(pending.router.state.location.pathname).toMatch(
              /^\/draft\//u,
            );
            expect(pending.router.state.location.pathname).not.toBe(
              "/draft/new",
            );
          });
          const draftId = useLandingDraftStore.getState().activeDraftId;
          if (draftId === null)
            throw new Error("New task navigation did not select a draft");
          expect(pending.router.state.location.pathname).toBe(
            `/draft/${draftId}`,
          );
          const draft = useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === draftId);
          expect(draft?.intro).toMatchObject({
            kind: "task",
            accountId: pending.accountId,
          });
          const clickedHistoryCommit = pending.historyEntries
            .slice(initialHistoryLength)
            .find(({ pathname }) => pathname === `/draft/${draftId}`);
          expect(clickedHistoryCommit).toEqual({
            action: "REPLACE",
            pathname: `/draft/${draftId}`,
          });
          expect(useTabsStore.getState().stripOrder).toContainEqual({
            kind: "draft",
            id: draftId,
          });
          expect(desktopStartupNavigationObserved()).toBe(true);
          await act(async () => {
            await flushActiveDesktopPerWindowProjection();
          });
          const routeAcknowledgement = await flushDesktopTabsPersistence();
          expect(routeAcknowledgement.revision).toBeGreaterThan(
            revisionBeforeStart,
          );
          expect(routeAcknowledgement.landingRejected).toBeUndefined();
          await pending.windowFile.flush();
          await pending.main.service.flush();
          const authoredPatch = pending.updates.find((patch) =>
            patch.landingDraftEdits?.some(
              (edit) =>
                (edit.kind === "create" && edit.draft.id === draftId) ||
                (edit.kind === "set" && edit.draftId === draftId),
            ),
          );
          expect(authoredPatch).toMatchObject({
            landingAdmissionId: pending.writeAdmissionId,
          });
          const routePatch = pending.updates.find(
            (patch) => patch.activeRoute === `/draft/${draftId}`,
          );
          expect(routePatch).toMatchObject({
            landingAdmissionId: pending.writeAdmissionId,
            activeRoute: `/draft/${draftId}`,
          });
          expect(pending.perWindow.landingProjection("window-1")).toMatchObject(
            {
              landingAdmissionId: pending.writeAdmissionId,
              activeLandingDraftId: draftId,
              activeRoute: `/draft/${draftId}`,
              landingDrafts: [expect.objectContaining({ id: draftId })],
            },
          );
          expect(preferenceStorage.currentDesktopClearRevision()).toBe(
            initialClearRevision,
          );
          const historyBeforeRecovery = pending.historyEntries.length;
          expect(pending.main.admissions.isVerified(pending.accountId)).toBe(
            true,
          );
          pending.setIndexReadable(true);
          await act(async () => {
            await pending.main.service.recoverLegacy();
            await pending.main.service.flush();
            await pending.windowFile.flush();
          });
          await waitFor(() => {
            expect(
              pending.perWindow
                .landingProjection("window-1")
                .landingDrafts.map(({ id }) => id),
            ).toEqual(expect.arrayContaining([pending.legacyDraftId, draftId]));
            expect(
              useLandingDraftStore.getState().drafts.map(({ id }) => id),
            ).toEqual(expect.arrayContaining([pending.legacyDraftId, draftId]));
            expect(desktopLandingRoutePending()).toBe(false);
            expect(desktopRestoredRouteWaiting()).toBe(false);
            expect(pending.router.state.status).toBe("idle");
          });
          expect(pending.router.state.location.pathname).toBe(
            `/draft/${draftId}`,
          );
          expect(useLandingDraftStore.getState().activeDraftId).toBe(draftId);
          expect(
            pending.historyEntries
              .slice(historyBeforeRecovery)
              .some(
                ({ pathname }) =>
                  pathname === `/draft/${pending.legacyDraftId}`,
              ),
          ).toBe(false);
          return;
        }

        const staleButton = screen.getByRole("button", { name: "New task" });
        expect(pending.main.admissions.isVerified(pending.accountId)).toBe(
          true,
        );
        const rendererAdmissionBeforeClear =
          preferenceStorage.desktopWriteAdmission();
        expect(rendererAdmissionBeforeClear).not.toBeNull();
        expect(rendererAdmissionBeforeClear?.accountId).toBe(pending.accountId);
        expect(rendererAdmissionBeforeClear?.clearRevision ?? 0).toBe(
          initialClearRevision ?? 0,
        );
        const sibling = pending.main.openWindow("window-clear-sibling");
        pending.setIndexReadable(true);
        pending.setHoldAdmissionNotices(true);
        pending.setHoldProjectionNotices(true);
        pending.main.bridge.holdCleared = true;
        const clear = await sibling.clear({
          requestId: "synthetic-sibling-accepted-clear",
        });
        expect(clear.revision).toBeGreaterThan(initialClearRevision ?? -1);
        await pending.main.service.flush();
        await pending.windowFile.flush();
        expect(preferenceStorage.currentDesktopClearRevision()).toBe(
          clear.revision,
        );
        expect(pending.main.service.publishedClearRevision()).toBe(
          clear.revision,
        );
        expect(preferenceStorage.desktopWriteAdmission()).toEqual(
          rendererAdmissionBeforeClear,
        );
        expect(desktopLandingRoutePending()).toBe(true);
        expect(desktopPendingLandingStartAdmission()).toBeNull();
        expect(screen.getByRole("button", { name: "New task" })).toBe(
          staleButton,
        );
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(useTabsStore.getState().stripOrder).toEqual([]);
        expect(pending.historyEntries).toHaveLength(initialHistoryLength);

        fireEvent.click(staleButton);
        expect(useLandingDraftStore.getState().drafts).toEqual([]);
        expect(useTabsStore.getState().stripOrder).toEqual([]);
        expect(pending.router.state.location.pathname).toBe("/draft/new");
        expect(pending.historyEntries).toHaveLength(initialHistoryLength);
        expect(desktopStartupNavigationObserved()).toBe(false);
        expect(
          pending.updates.some(
            ({ landingDraftEdits }) => (landingDraftEdits?.length ?? 0) > 0,
          ),
        ).toBe(false);
      } finally {
        await pending.dispose();
      }
    },
  );
});

function resetStores(): void {
  setEpicCanvasDesktopProjectionBridge(null);
  setLandingDraftDesktopProjectionBridge(null);
  setActiveDesktopPerWindowProjectionBridge(null);
  setDesktopEpicOwnershipBridge(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetLandingDraftsForTests();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
}
