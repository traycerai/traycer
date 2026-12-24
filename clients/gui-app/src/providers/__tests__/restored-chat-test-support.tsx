/**
 * A window that quit with a chat in front, started again over main's own
 * window and account state: the real provider, account gate and tab claim.
 */
import "@/lib/epics/epic-parking-open-tabs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, render, waitFor } from "@testing-library/react";
import { use, type ReactNode } from "react";
import { expect } from "vitest";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { DesktopStateStore } from "../../../../desktop/src/electron-main/windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../../../desktop/src/electron-main/windows/per-window-state";
import { StartupKeysBridge } from "@/components/layout/bridges/startup-keys-bridge";
import {
  SelectedRestoredChatDraftContext,
  useClaimedRestoredChatDraft,
  useRestoredChatDraft,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import type {
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { WindowsBridgeProvider } from "@/providers/windows-bridge-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import {
  recordLocalChatDraftOwner,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { clearDesktopTabsPersistence } from "@/stores/tabs/desktop-tabs-persistence";
import { useTabsStore } from "@/stores/tabs/store";

const WINDOW_ID = "window-1";
export const RESTORED_ACCOUNT = "account-restored";
export const RESTORED_HOST = "host-restored";
export const RESTORED_EPIC = "epic-restored";
const CHAT_ID = "chat-restored";
const TILE_INSTANCE_ID = "tile-restored";
const PROFILE = {
  userId: RESTORED_ACCOUNT,
  userName: "Restored",
  email: "restored@example.test",
};

/** What main answers the window, and when. */
export interface MainAnswers {
  readonly firstRead: Promise<void>;
  readonly localHostId: Promise<string | null>;
  readonly keepsTabs: boolean;
  /** Every read of the window's tasks after the first fails. */
  readonly laterReadsFail: boolean;
}

export const PROMPT_ANSWERS: MainAnswers = {
  firstRead: Promise.resolve(),
  localHostId: Promise.resolve(RESTORED_HOST),
  keepsTabs: true,
  laterReadsFail: false,
};

export interface RestoredWindow {
  /** The chat that was in front when the window was saved. */
  readonly savedTile: StartupChatTile;
  /** Renders the window; `app` shows once the account gate opens. */
  readonly start: (answers: MainAnswers, app: ReactNode) => void;
  readonly firstLoadDone: () => Promise<void>;
  /** Holds the account's records back; answers the way to let them through. */
  readonly holdAccountRecords: () => () => void;
  /** The draft whose message box may open before the chat's session. */
  readonly boxDraft: () => BoundRestoredChatDraft | null;
  readonly close: () => Promise<void>;
}

/** The stored sign-in is read. */
export function signIn(): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: PROFILE,
      contextMetadata: { userId: RESTORED_ACCOUNT, username: "Restored" },
    });
  });
}

export function openTasks(): readonly string[] {
  return useEpicCanvasStore.getState().openTabOrder;
}

function resetTabStores(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
}

/** Saves the window as the app does with a chat in front. */
async function saveWithChatInFront(
  file: DesktopStateStore,
): Promise<StartupChatTile> {
  const viewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(RESTORED_EPIC, "Restored task");
  useEpicCanvasStore.getState().openTileInTab(viewTabId, {
    type: "chat",
    id: CHAT_ID,
    instanceId: TILE_INSTANCE_ID,
    name: "Restored chat",
    hostId: RESTORED_HOST,
  });
  recordLocalChatDraftOwner({
    tabId: viewTabId,
    epicId: RESTORED_EPIC,
    instanceId: TILE_INSTANCE_ID,
    chatId: CHAT_ID,
    hostId: RESTORED_HOST,
    ownerUserId: RESTORED_ACCOUNT,
  });
  const state = useEpicCanvasStore.getState();
  await file.setWindowSnapshot(WINDOW_ID, {
    revision: 1,
    epicTabs: projectTabsForDesktop(state) ?? [],
    activeTabId: viewTabId,
    canvasByTabId: projectCanvasByTabIdForDesktop(state) ?? {},
    landingDrafts: [],
    activeLandingDraftId: null,
    activeRoute: `/epics/${RESTORED_EPIC}/${viewTabId}`,
    tabStripLayout: null,
  });
  await file.flush();
  resetTabStores();
  return {
    epicId: RESTORED_EPIC,
    chatId: CHAT_ID,
    viewTabId,
    tileInstanceId: TILE_INSTANCE_ID,
  };
}

/** Main's window bridge, answered by main's own window state. */
function windowsBridge(
  windows: PerWindowState,
  answers: MainAnswers,
  stops: Array<() => void>,
): DesktopWindowsBridge {
  let reads = 0;
  const handlers = new Set<(snapshot: DesktopPerWindowSnapshot) => void>();
  const onWindowChange = (change: PerWindowStateChange): void => {
    if (change.windowId !== WINDOW_ID || change.origin === "update") return;
    for (const handler of handlers) handler(change.snapshot);
  };
  windows.on("change", onWindowChange);
  stops.push(() => windows.off("change", onWindowChange));
  const nothing = { dispose: () => undefined };
  return {
    windowId: WINDOW_ID,
    list: () => Promise.resolve([]),
    onChange: () => nothing,
    requestNew: () => Promise.resolve(),
    requestFocus: () => Promise.resolve(),
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: () =>
      Promise.resolve({ result: "moved" as const, windowId: "window-2" }),
    ownership: {
      snapshot: () => Promise.resolve([]),
      claim: () => Promise.resolve({ ok: true as const }),
      release: () => Promise.resolve(),
      onChange: () => nothing,
    },
    perWindowState: {
      get: async () => {
        reads += 1;
        if (reads === 1) await answers.firstRead;
        else if (answers.laterReadsFail)
          throw new Error("synthetic read failure");
        return windows.landingProjection(WINDOW_ID);
      },
      capabilities: () =>
        Promise.resolve(
          answers.keepsTabs
            ? windows.capabilities()
            : { schemaVersion: 1, features: [] },
        ),
      update: (patch) => windows.update(WINDOW_ID, patch),
      onChange: (handler) => {
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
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
      set: () =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      onChange: () => nothing,
    },
  };
}

export async function createRestoredWindow(): Promise<RestoredWindow> {
  const stops: Array<() => void> = [];
  const directory = await mkdtemp(join(tmpdir(), "traycer-restored-window-"));
  const session = new DesktopStateTestAuthSession();
  const signedIn: VerifiedDesktopAuthSessionSnapshot = {
    status: "signed-in",
    token: "synthetic-token",
    profile: PROFILE,
    credentialVersion: 1,
    verified: true,
  };
  session.set(signedIn);
  const main = await DesktopStateTestMain.createWithSession(session);
  const file = new DesktopStateStore({
    filePath: join(directory, "desktop-windows.json"),
    logger: { warn: () => undefined, error: () => undefined },
  });
  await file.load();
  const savedTile = await saveWithChatInFront(file);
  const windows = new PerWindowState(file);
  main.attachSavedLandingWindows(windows, file);
  stops.push(windows.followAccounts(main.admissions));

  // Main binds the window as it loads the account, before it answers.
  let recordsHeld: Promise<void> = Promise.resolve();
  const load = main.bridge.loadAccount.bind(main.bridge);
  main.bridge.loadAccount = async (request) => {
    await recordsHeld;
    const answer = await load(request);
    if (answer.kind === "loaded")
      await windows.bindLandingAccount(
        WINDOW_ID,
        request.accountId,
        request.admissionId,
      );
    return answer;
  };
  await openDesktopPreferences(main.bridge);

  let firstLoad = false;
  let boxDraft: BoundRestoredChatDraft | null = null;
  function Shell(props: { readonly app: ReactNode }) {
    firstLoad = useWindowsBridgeHydrated();
    const signedIn = useAuthStore((state) => state.status === "signed-in");
    const { epicId, viewTabId, tileInstanceId } = saved.tile;
    const draft = useClaimedRestoredChatDraft(
      useRestoredChatDraft(epicId, viewTabId, tileInstanceId),
    );
    return (
      <SelectedRestoredChatDraftContext value={draft}>
        <BoxDraftProbe />
        {signedIn ? (
          <AccountPreferencesGate>
            <StartupKeysBridge admitted />
            {props.app}
          </AccountPreferencesGate>
        ) : null}
      </SelectedRestoredChatDraftContext>
    );
  }
  function BoxDraftProbe() {
    boxDraft = use(SelectedRestoredChatDraftContext);
    return null;
  }

  return {
    savedTile,
    start: (answers, app) => {
      const runnerHost = Object.assign(
        createFakeRunnerHost({
          getLastKnownLocalHostId: () => answers.localHostId,
        }),
        { windows: windowsBridge(windows, answers, stops) },
      );
      render(
        <RunnerHostProvider runnerHost={runnerHost}>
          <WindowsBridgeProvider>
            <Shell app={app} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
    },
    firstLoadDone: () =>
      waitFor(() => {
        expect(firstLoad).toBe(true);
      }),
    holdAccountRecords: () => {
      const held = Promise.withResolvers<void>();
      recordsHeld = held.promise;
      return held.resolve;
    },
    boxDraft: () => boxDraft,
    close: async () => {
      for (const stop of stops.toReversed()) stop();
      clearDesktopTabsPersistence();
      bindAccountPreferences(null);
      useAuthStore.setState(useAuthStore.getInitialState(), true);
      resetTabStores();
      await main.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
