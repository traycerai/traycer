import "fake-indexeddb/auto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopStateStore } from "../../../../desktop/src/electron-main/windows/desktop-state-store";
import { PerWindowState } from "../../../../desktop/src/electron-main/windows/per-window-state";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeProvider } from "@/providers/windows-bridge-provider";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { epicCanvasKey } from "@/lib/persist";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  useWindowsBridge,
  useWindowsBridgeHydrated,
} from "@/providers/windows-bridge-context";
import {
  getDesktopEpicOwnershipBridge,
  setDesktopEpicOwnershipBridge,
} from "@/lib/windows/desktop-epic-ownership";
import {
  flushActiveDesktopPerWindowProjection,
  setActiveDesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import {
  setEpicCanvasBrowserPersistenceHydrating,
  setEpicCanvasBrowserPersistenceStorage,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  CANVAS_BROWSER_DB_NAME,
  drainCanvasBrowserStorage,
} from "@/stores/epics/canvas/canvas-browser-storage";
import { clear, createStore } from "idb-keyval";
import {
  emptyLandingDraftWorkspaceSnapshot,
  EMPTY_LANDING_DRAFT_CONTENT,
  resetLandingDraftsForTests,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { emptyTabStripLayout, flattenLayoutRefs } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { useHeaderTabForRef } from "@/stores/tabs/use-header-tabs";
import {
  consumeDesktopRestoredRoute,
  desktopLandingRoutePending,
  flushDesktopTabsPersistence,
  noteDesktopStartupNavigation,
  updateDesktopTabsActiveRoute,
} from "@/stores/tabs/desktop-tabs-persistence";
import { getTabSplitCompatibility } from "@/stores/tabs/tab-split-compatibility";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetCrossWindowEpicVisibilityForTests } from "@/lib/epics/cross-window-epic-visibility";
import {
  __setBrowserDocumentHiddenForTests,
  isDocumentVisible,
  isWindowOnScreen,
  setDesktopWindowOnScreen,
} from "@/lib/dom/document-visibility";
import { RETRY_DELAYS_MS } from "@/lib/epics/bounded-retry";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import {
  acquireBrowserMediaEntry,
  RELEASE_GRACE_MS,
  type MediaPeer,
  type MediaPeerFactory,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  DesktopAuthSessionSnapshot,
  DesktopEpicVisibilityEntry,
  DesktopJsonValue,
  DesktopOwnershipEntry,
  DesktopPerWindowStateCapabilities,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
  DesktopPerWindowStateUpdateAcknowledgement,
  DesktopWindowSummary,
  DesktopWindowsBridge,
} from "@/lib/windows/types";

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

function BridgeProbe(props: {
  readonly onBridge: (bridge: DesktopWindowsBridge | null) => void;
}) {
  const bridge = useWindowsBridge();
  useEffect(() => {
    props.onBridge(bridge);
  }, [bridge, props]);
  return <div data-testid="bridge-state">{bridge?.windowId ?? "none"}</div>;
}

function HydrationProbe() {
  const hasHydrated = useWindowsBridgeHydrated();
  return (
    <div data-testid="hydration-state">
      {hasHydrated ? "hydrated" : "pending"}
    </div>
  );
}

function LandingDraftVisibilityProbe(props: { readonly draftId: string }) {
  const tab = useHeaderTabForRef({ kind: "draft", id: props.draftId });
  return <div data-testid="account-draft-tab">{tab?.id ?? "hidden"}</div>;
}

function createDeferred<T>() {
  let resolvePromise: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: (value: T): void => {
      if (resolvePromise === null) {
        throw new Error("Deferred promise was not initialized");
      }
      resolvePromise(value);
    },
  };
}

function emptyPerWindowSnapshot(): DesktopPerWindowSnapshot {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

function tabsStorageKey(): string {
  const name = useTabsStore.persist.getOptions().name;
  if (name === undefined)
    throw new Error("tabs persistence storage key missing");
  return name;
}

function landingTextContent(text: string): JsonContent {
  if (text.length === 0) return EMPTY_LANDING_DRAFT_CONTENT;
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

// The desktop projection carries `content` as opaque `DesktopJsonValue`; this
// mirrors `landingTextContent` in that shape so round-trip assertions can
// compare the projected content by value.
function landingDesktopContent(text: string): DesktopJsonValue {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

describe("<WindowsBridgeProvider />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
  });

  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    // The browser canvas adapter keeps one IndexedDB connection for the
    // module's life: empty the database between tests rather than swapping it,
    // and stop routing saves into it before the store reset below queues one.
    setEpicCanvasBrowserPersistenceStorage(null);
    setEpicCanvasBrowserPersistenceHydrating(false);
    await drainCanvasBrowserStorage();
    await clear(createStore(CANVAS_BROWSER_DB_NAME, "canvases"));
    resetStores();
    window.localStorage.clear();
  });

  it("keeps browser tab reconciliation pending until the account canvas hydrates", async () => {
    const accountId = "user:alice@example.com";
    const accountTabs = [
      { tabId: "tab-account-b", epicId: "epic-b", name: "Beta" },
      { tabId: "tab-account-a", epicId: "epic-a", name: "Alpha" },
    ] as const;
    window.localStorage.setItem(
      epicCanvasKey(accountId),
      JSON.stringify({
        state: {
          tabsById: Object.fromEntries(
            accountTabs.map((tab) => [
              tab.tabId,
              {
                ...tab,
              },
            ]),
          ),
          canvasByTabId: Object.fromEntries(
            accountTabs.map((tab) => [
              tab.tabId,
              {
                root: null,
                activePaneId: null,
                tilesByInstanceId: {},
                sizesByGroupId: {},
              },
            ]),
          ),
          openTabOrder: accountTabs.map((tab) => tab.tabId),
          activeTabId: accountTabs[0].tabId,
          mostRecentTabIdByEpicId: Object.fromEntries(
            accountTabs.map((tab) => [tab.epicId, tab.tabId]),
          ),
          artifactTreeByEpicId: Object.fromEntries(
            accountTabs.map((tab) => [tab.epicId, []]),
          ),
        },
        version: 1,
      }),
    );

    // Model the pre-auth startup state: the lifecycle bridge mounts beneath
    // auth.start(), so its initial signed-out hydration effect must wait.
    useAuthStore.setState({
      status: "signing-in",
      profile: null,
      contextMetadata: null,
    });
    useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
    useTabsStore
      .getState()
      .setStripOrder(
        accountTabs.map((tab) => ({ kind: "epic" as const, id: tab.tabId })),
      );

    render(
      <RunnerHostProvider runnerHost={createBaseRunnerHost()}>
        <WindowsBridgeProvider>
          <EpicCanvasPersistLifecycleBridge>
            <HydrationProbe />
          </EpicCanvasPersistLifecycleBridge>
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect(screen.getByTestId("hydration-state").textContent).toBe("pending");
    expect(useTabsStore.getState().stripOrder).toEqual([
      { kind: "epic", id: "tab-account-b" },
      { kind: "epic", id: "tab-account-a" },
    ]);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: accountId,
          userName: "alice@example.com",
          email: "alice@example.com",
        },
        contextMetadata: { userId: accountId, username: "alice@example.com" },
      });
    });

    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
        "tab-account-b",
        "tab-account-a",
      ]);
      expect(
        useEpicCanvasStore.getState().tabsById["tab-account-b"]?.epicId,
      ).toBe("epic-b");
      expect(
        useEpicCanvasStore.getState().tabsById["tab-account-a"]?.epicId,
      ).toBe("epic-a");
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });

    expect(useTabsStore.getState().stripOrder).toEqual([
      { kind: "epic", id: "tab-account-b" },
      { kind: "epic", id: "tab-account-a" },
    ]);
  });

  it("resolves a desktop bridge only when ownership claim/release are exposed", async () => {
    const fake = createDesktopWindowsBridge();
    const observed: Array<DesktopWindowsBridge | null> = [];

    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(fake.bridge)}>
        <WindowsBridgeProvider>
          <BridgeProbe
            onBridge={(bridge) => {
              observed.push(bridge);
            }}
          />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "window-1",
    );
    await waitFor(() => {
      expect(observed.at(-1)).toBe(fake.bridge);
      expect(getDesktopEpicOwnershipBridge()).toBe(fake.bridge);
    });
  });

  it("does not replay legacy localStorage migration from renderer bootstrap", async () => {
    const fake = createDesktopWindowsBridge();
    window.localStorage.setItem(
      "traycer-gui-app:epic-canvas:anon",
      JSON.stringify({
        state: {
          openEpicTabs: [{ id: "epic-a", name: "Alpha" }],
          activeEpicId: "epic-a",
        },
      }),
    );
    window.localStorage.setItem(
      "traycer-gui-app:draft",
      JSON.stringify({
        state: {
          draft: { id: "draft-a", prompt: "Continue the plan" },
        },
      }),
    );

    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(fake.bridge)}>
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "window-1",
    );
    expect(fake.perWindowUpdates).toEqual([]);
    expect(
      window.localStorage.getItem("traycer-gui-app:epic-canvas:anon"),
    ).not.toBeNull();
    expect(window.localStorage.getItem("traycer-gui-app:draft")).not.toBeNull();
  });

  it("keeps desktop hydration pending until the per-window snapshot is applied", async () => {
    const fake = createDesktopWindowsBridge();
    const deferredSnapshot = createDeferred<DesktopPerWindowSnapshot>();
    const delayedBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => deferredSnapshot.promise,
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(delayedBridge)}
      >
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect(screen.getByTestId("hydration-state").textContent).toBe("pending");

    await act(async () => {
      deferredSnapshot.resolve(emptyPerWindowSnapshot());
      await deferredSnapshot.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
  });

  it("saves and restores the reordered, split window after an unchanged launch probe", async () => {
    const directory = await mkdtemp(join(tmpdir(), "desktop-tab-layout-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const fake = createDesktopWindowsBridge();
    const windowId = fake.bridge.windowId;
    const mountWindow = (main: PerWindowState) => {
      const bridge: DesktopWindowsBridge = {
        ...fake.bridge,
        perWindowState: {
          ...fake.bridge.perWindowState,
          get: () => Promise.resolve(main.landingProjection(windowId)),
          capabilities: () => Promise.resolve(main.capabilities()),
          update: (patch) => main.update(windowId, patch),
        },
      };
      return render(
        <RunnerHostProvider runnerHost={createRunnerHostWithWindows(bridge)}>
          <WindowsBridgeProvider>
            <HydrationProbe />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
    };
    const tabA = { kind: "epic", id: "tab-a" } as const;
    const tabB = { kind: "epic", id: "tab-b" } as const;
    const tabC = { kind: "epic", id: "tab-c" } as const;
    // Saved in the old shape; loading the file turns it into the new one.
    const savedRoute = "/epics/epic-c/tab-c";
    const restoredRoute = "/task/epic-c/tab-c";
    try {
      const disk = new DesktopStateStore({ filePath, logger });
      await disk.load();
      const main = new PerWindowState(disk);
      const legacy = await main.update(windowId, {
        epicTabs: [
          { id: tabA.id, epicId: "epic-a", name: "Alpha" },
          { id: tabB.id, epicId: "epic-b", name: "Beta" },
          { id: tabC.id, epicId: "epic-c", name: "Gamma" },
        ],
        activeTabId: tabA.id,
      });
      const before = await readFile(filePath, "utf8");
      const mounted = mountWindow(main);
      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
      });
      expect(getTabSplitCompatibility().supported).toBe(true);
      expect(main.landingProjection(windowId).revision).toBe(legacy.revision);
      expect(await readFile(filePath, "utf8")).toBe(before);

      const savedLayout = await act(async () => {
        const tabs = useTabsStore.getState();
        tabs.setStripOrder([tabC, tabA, tabB]);
        tabs.pair({
          left: tabA,
          right: tabB,
          splitId: "saved-split",
          leftRatio: 0.4,
        });
        tabs.focusRef(tabC);
        updateDesktopTabsActiveRoute(savedRoute);
        await flushDesktopTabsPersistence();
        return useTabsStore.getState().items;
      });
      expect(savedLayout.map(({ kind }) => kind)).toEqual(["tab", "split"]);
      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
        tabC,
        tabA,
        tabB,
      ]);
      await disk.flush();
      expect(await readFile(filePath, "utf8")).toContain(savedRoute);
      mounted.unmount();
      resetStores();

      const restartedDisk = new DesktopStateStore({ filePath, logger });
      await restartedDisk.load();
      const restarted = new PerWindowState(restartedDisk);
      expect(restarted.landingProjection(windowId)).toMatchObject({
        tabStripLayout: { items: savedLayout },
        activeRoute: restoredRoute,
      });
      mountWindow(restarted);
      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
      });
      expect(getTabSplitCompatibility().supported).toBe(true);
      expect(useTabsStore.getState().items).toEqual(savedLayout);
      expect(consumeDesktopRestoredRoute()).toBe(restoredRoute);
    } finally {
      cleanup();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("fails closed when the capability handshake acknowledges an older revision", async () => {
    const fake = createDesktopWindowsBridge();
    const capabilities = {
      schemaVersion: 2,
      features: ["tab-strip-layout-v2", "active-route-v1"],
    } as const;
    const staleHandshakeBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () =>
          Promise.resolve({ ...emptyPerWindowSnapshot(), revision: 5 }),
        capabilities: () => Promise.resolve(capabilities),
        update: () => Promise.resolve({ capabilities, revision: 4 }),
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(staleHandshakeBridge)}
      >
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
    expect(getTabSplitCompatibility().supported).toBe(false);
  });

  it.each([
    [
      "safe IPC fault",
      "Desktop state fault: DesktopStateFileUnreadableError (EACCES)",
      { code: "EACCES", name: "DesktopStateFileUnreadableError" },
    ],
    [
      "legacy IPC fault",
      "the window state was not saved: EACCES: permission denied, open '/home/alice/.traycer/desktop-windows.json'",
      { code: null, name: "Error" },
    ],
  ])(
    "logs a failed capability probe with safe fault fields (%s)",
    async (_kind, message, error) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      const { bridge } = createDesktopWindowsBridge();
      const failingBridge: DesktopWindowsBridge = {
        ...bridge,
        perWindowState: {
          ...bridge.perWindowState,
          capabilities: () =>
            Promise.resolve({
              schemaVersion: 2,
              features: ["tab-strip-layout-v2", "active-route-v1"],
            }),
          update: () => Promise.reject(new Error(message)),
        },
      };
      try {
        render(
          <RunnerHostProvider
            runnerHost={createRunnerHostWithWindows(failingBridge)}
          >
            <WindowsBridgeProvider>
              <HydrationProbe />
            </WindowsBridgeProvider>
          </RunnerHostProvider>,
        );
        await waitFor(() => {
          expect(screen.getByTestId("hydration-state").textContent).toBe(
            "hydrated",
          );
        });
        expect(warn).toHaveBeenCalledWith(
          `[traycer-gui] ${JSON.stringify({
            source: "gui-app",
            level: "warn",
            message: "[windows-bridge] desktop tab persistence unavailable",
            fields: { error },
          })}`,
        );
        expect(getTabSplitCompatibility().supported).toBe(false);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it("keeps a subscribed newer snapshot when the initial get resolves stale", async () => {
    const fake = createDesktopWindowsBridge();
    const deferredSnapshot = createDeferred<DesktopPerWindowSnapshot>();
    const capabilities = {
      schemaVersion: 2,
      features: ["tab-strip-layout-v2", "active-route-v1"],
    } as const;
    const racedBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => deferredSnapshot.promise,
        capabilities: () => Promise.resolve(capabilities),
        update: () => Promise.resolve({ capabilities, revision: 3 }),
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(racedBridge)}>
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    fake.emitPerWindowSnapshot({
      ...emptyPerWindowSnapshot(),
      revision: 2,
      epicTabs: [{ id: "tab-new", epicId: "epic-new", name: "New" }],
      activeTabId: "tab-new",
    });
    await act(async () => {
      deferredSnapshot.resolve({
        ...emptyPerWindowSnapshot(),
        revision: 1,
        epicTabs: [{ id: "tab-old", epicId: "epic-old", name: "Old" }],
        activeTabId: "tab-old",
      });
      await deferredSnapshot.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
    expect(useEpicCanvasStore.getState().tabsById["tab-new"]).toBeDefined();
    expect(useEpicCanvasStore.getState().tabsById["tab-old"]).toBeUndefined();
  });

  it("checks the tab update acknowledgement against a revision observed while the snapshot read is pending", async () => {
    const fake = createDesktopWindowsBridge();
    const deferredSnapshot = createDeferred<DesktopPerWindowSnapshot>();
    const deferredCapabilities =
      createDeferred<DesktopPerWindowStateCapabilities>();
    const capabilitiesRead = vi.fn(() => deferredCapabilities.promise);
    const acknowledgement: DesktopPerWindowStateUpdateAcknowledgement = {
      capabilities: {
        schemaVersion: 2,
        features: ["tab-strip-layout-v2", "active-route-v1"],
      },
      revision: 6,
    };
    const update = vi.fn(() => Promise.resolve(acknowledgement));
    const racedBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => deferredSnapshot.promise,
        capabilities: capabilitiesRead,
        update,
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(racedBridge)}>
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect(screen.getByTestId("hydration-state").textContent).toBe("pending");
    expect(capabilitiesRead).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();

    fake.emitPerWindowSnapshot({
      ...emptyPerWindowSnapshot(),
      revision: 7,
      epicTabs: [{ id: "tab-newest", epicId: "epic-newest", name: "Newest" }],
      activeTabId: "tab-newest",
    });
    await act(async () => {
      deferredCapabilities.resolve({
        schemaVersion: 2,
        features: ["tab-strip-layout-v2", "active-route-v1"],
      });
      await deferredCapabilities.promise;
    });
    expect(screen.getByTestId("hydration-state").textContent).toBe("pending");
    expect(update).not.toHaveBeenCalled();

    await act(async () => {
      deferredSnapshot.resolve({
        ...emptyPerWindowSnapshot(),
        revision: 5,
        epicTabs: [{ id: "tab-stale", epicId: "epic-stale", name: "Stale" }],
        activeTabId: "tab-stale",
      });
      await deferredSnapshot.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.invocationCallOrder[0]).toBeGreaterThan(
      capabilitiesRead.mock.invocationCallOrder[0] ?? 0,
    );
    expect(useEpicCanvasStore.getState().tabsById["tab-newest"]).toBeDefined();
    expect(useEpicCanvasStore.getState().tabsById["tab-stale"]).toBeUndefined();
    expect(getTabSplitCompatibility().supported).toBe(false);
  });

  it("keeps desktop tab persistence enabled when a newer snapshot arrives while the capability probe awaits acknowledgement", async () => {
    const fake = createDesktopWindowsBridge();
    const capabilities = {
      schemaVersion: 2,
      features: ["tab-strip-layout-v2", "active-route-v1"],
    } as const;
    const probeAck =
      createDeferred<DesktopPerWindowStateUpdateAcknowledgement>();
    const updates: DesktopPerWindowStatePatch[] = [];
    const update = vi.fn((patch: DesktopPerWindowStatePatch) => {
      updates.push(patch);
      if (updates.length === 1) return probeAck.promise;
      return Promise.resolve({ capabilities, revision: 7 });
    });
    const racedBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () =>
          Promise.resolve({ ...emptyPerWindowSnapshot(), revision: 5 }),
        capabilities: () => Promise.resolve(capabilities),
        update,
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(racedBridge)}>
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    await waitFor(() => {
      expect(update).toHaveBeenCalledOnce();
    });

    // Main pushes a newer snapshot (e.g. landing-restore after account bind)
    // while the empty probe is still waiting on the write batch for revision 5.
    fake.emitPerWindowSnapshot({
      ...emptyPerWindowSnapshot(),
      revision: 6,
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      activeRoute: "/epics/epic-a/tab-a",
    });

    await act(async () => {
      probeAck.resolve({ capabilities, revision: 5 });
      await probeAck.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
    expect(getTabSplitCompatibility().supported).toBe(true);

    await act(async () => {
      updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
      await flushDesktopTabsPersistence();
    });
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ activeRoute: "/epics/epic-a/tab-a" });
  });

  it("still marks hydration complete when the per-window snapshot fetch rejects", async () => {
    const fake = createDesktopWindowsBridge();
    const failingBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => Promise.reject(new Error("perWindowState.get failed")),
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(failingBridge)}
      >
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect(screen.getByTestId("hydration-state").textContent).toBe("pending");

    await waitFor(() => {
      expect(screen.getByTestId("hydration-state").textContent).toBe(
        "hydrated",
      );
    });
    expect(fake.perWindowUpdates).toEqual([]);
  });

  it("does not write the restored per-window snapshot back during first hydration", async () => {
    vi.useFakeTimers();
    const fake = createDesktopWindowsBridge();
    const restoredSnapshot = {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "restored" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: landingDesktopContent("Continue restored work"),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    } satisfies DesktopPerWindowSnapshot;
    const restoredBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => Promise.resolve(restoredSnapshot),
      },
    } satisfies DesktopWindowsBridge;

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(restoredBridge)}
      >
        <WindowsBridgeProvider>
          <HydrationProbe />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId("hydration-state").textContent).toBe("hydrated");
    expect(fake.perWindowUpdates).toEqual([]);

    await act(async () => {
      await Promise.resolve();
    });

    expect(fake.perWindowUpdates).toEqual([]);
  });

  it("keeps the non-desktop fallback when ownership claim/release are missing", async () => {
    const fake = createDesktopWindowsBridge();
    const incompleteBridge = {
      windowId: fake.bridge.windowId,
      list: () => fake.bridge.list(),
      onChange: (handler: Parameters<typeof fake.bridge.onChange>[0]) =>
        fake.bridge.onChange(handler),
      requestNew: (route: string) => fake.bridge.requestNew(route),
      requestFocus: (windowId: string) => fake.bridge.requestFocus(windowId),
      requestClose: (windowId: string) => fake.bridge.requestClose(windowId),
      requestOpenEpicInNewWindow: (
        epicId: string,
        title: string,
        tabId: string,
      ) => fake.bridge.requestOpenEpicInNewWindow(epicId, title, tabId),
      ownership: {
        snapshot: (admission: number | undefined) =>
          fake.bridge.ownership.snapshot(admission),
        onChange: (
          handler: Parameters<typeof fake.bridge.ownership.onChange>[0],
        ) => fake.bridge.ownership.onChange(handler),
      },
      perWindowState: fake.bridge.perWindowState,
      authSession: fake.bridge.authSession,
    };
    const observed: Array<DesktopWindowsBridge | null> = [];

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(incompleteBridge)}
      >
        <WindowsBridgeProvider>
          <BridgeProbe
            onBridge={(bridge) => {
              observed.push(bridge);
            }}
          />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "none",
    );
    expect(observed.at(-1)).toBeNull();
    expect(getDesktopEpicOwnershipBridge()).toBeNull();

    const storageKey = tabsStorageKey();
    window.localStorage.removeItem(storageKey);
    useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
    useTabsStore
      .getState()
      .setStripOrder([{ kind: "epic", id: "browser-tab" }]);
    expect(getTabSplitCompatibility().supported).toBe(true);
    expect(window.localStorage.getItem(storageKey)).not.toBeNull();
  });

  it("flushes file-edit recovery on pagehide/beforeunload without a desktop bridge (web path)", async () => {
    const close = vi.spyOn(fileEditRuntimeRegistry, "flushForWindowClose");
    const flushRecoverySpy = vi
      .spyOn(fileEditRuntimeRegistry, "flushRecovery")
      .mockResolvedValue(undefined);

    render(
      <RunnerHostProvider runnerHost={createBaseRunnerHost()}>
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );

    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "none",
    );

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(flushRecoverySpy).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new Event("beforeunload"));
    });
    expect(flushRecoverySpy).toHaveBeenCalledTimes(2);

    expect(close).not.toHaveBeenCalled();
    close.mockRestore();
    flushRecoverySpy.mockRestore();
  });

  it("coalesces bursty desktop per-window projections into one bridge write", async () => {
    const fake = createDesktopWindowsBridge();
    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(fake.bridge)}>
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "window-1",
    );

    vi.useFakeTimers();
    let draftId = "";
    let tabId = "";
    act(() => {
      tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
      useEpicCanvasStore.getState().renameTab(tabId, "A Prime");
      draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, landingTextContent("first prompt"), null);
    });

    expect(fake.perWindowUpdates).toEqual([]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(fake.perWindowUpdates).toHaveLength(1);
    const firstUpdate = fake.perWindowUpdates[0];
    expect(firstUpdate.epicTabs).toEqual([
      { id: tabId, epicId: "epic-a", name: "A Prime" },
    ]);
    expect(firstUpdate.activeTabId).toBe(tabId);
    expect(firstUpdate.landingDraftEdits).toMatchObject([
      { kind: "create", draft: { id: draftId } },
      {
        kind: "set",
        draftId,
        fields: { content: landingDesktopContent("first prompt") },
      },
    ]);
  });

  it("keeps the latest state when multiple projections land in one debounce window", async () => {
    const fake = createDesktopWindowsBridge();
    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(fake.bridge)}>
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "window-1",
    );

    vi.useFakeTimers();
    let draftId = "";
    let tabA = "";
    let tabB = "";
    act(() => {
      tabA = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
      tabB = useEpicCanvasStore.getState().openEpicTab("epic-b", "B");
      draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, landingTextContent("old prompt"), null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, landingTextContent("new prompt"), null);
      expect(draftId.length).toBeGreaterThan(0);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(fake.perWindowUpdates).toHaveLength(1);
    const latestUpdate = fake.perWindowUpdates[0];
    expect(latestUpdate.epicTabs).toEqual([
      { id: tabA, epicId: "epic-a", name: "A" },
      { id: tabB, epicId: "epic-b", name: "B" },
    ]);
    expect(latestUpdate.activeTabId).toBe(tabB);
    expect(latestUpdate.landingDraftEdits).toMatchObject([
      {
        kind: "create",
        draft: {
          id: draftId,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
        },
      },
      {
        kind: "set",
        draftId,
        fields: { content: landingDesktopContent("old prompt") },
      },
      {
        kind: "set",
        draftId,
        fields: { content: landingDesktopContent("new prompt") },
      },
    ]);
    expect(latestUpdate.activeLandingDraftId).toBeDefined();
  });

  it("flushes the final debounced projection before teardown-sensitive boundaries", async () => {
    const fake = createDesktopWindowsBridge();
    render(
      <RunnerHostProvider runnerHost={createRunnerHostWithWindows(fake.bridge)}>
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    expect((await screen.findByTestId("bridge-state")).textContent).toBe(
      "window-1",
    );

    vi.useFakeTimers();
    let draftId = "";
    let tabA = "";
    let tabB = "";
    act(() => {
      tabA = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
      tabB = useEpicCanvasStore.getState().openEpicTab("epic-b", "B");
      draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore
        .getState()
        .setDraftContent(draftId, landingTextContent("final prompt"), null);
    });

    await act(async () => {
      await flushActiveDesktopPerWindowProjection();
    });

    expect(fake.perWindowUpdates).toHaveLength(1);
    const flushedUpdate = fake.perWindowUpdates[0];
    expect(flushedUpdate.epicTabs).toEqual([
      { id: tabA, epicId: "epic-a", name: "A" },
      { id: tabB, epicId: "epic-b", name: "B" },
    ]);
    expect(flushedUpdate.activeTabId).toBe(tabB);
    expect(flushedUpdate.landingDraftEdits).toMatchObject([
      { kind: "create", draft: { id: draftId } },
      {
        kind: "set",
        draftId,
        fields: { content: landingDesktopContent("final prompt") },
      },
    ]);

    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.perWindowUpdates).toHaveLength(1);
  });
});

// ── Renderer parking's cross-window channel, as the PROVIDER installs it ────
//
// `installCrossWindowEpicVisibility` is itself well pinned in
// `lib/epics/__tests__/epic-parking.test.ts` - which calls it DIRECTLY. That
// left the one line that ever calls it in production
// (`installDesktopWindowsBridge`) unpinned, and the gap is not cosmetic:
// deleting that call leaves every one of those tests green while the whole
// cross-window arm goes inert, so window A parks an Epic that is on screen in
// window B and nothing in the suite notices. Measured before these pins
// existed: the call replaced by a no-op teardown, 37/37 still passing.
//
// So these render the REAL provider and observe the channel from the far side
// of the bridge - the outbound report main receives, an inbound map deciding a
// real park, and the teardown - rather than asserting that some installer was
// called.

interface FakeEpicVisibilityChannel {
  readonly channel: NonNullable<DesktopWindowsBridge["epicVisibility"]>;
  /** Every roll-up this window pushed to main, in order. */
  readonly reports: ReadonlyArray<readonly string[]>;
  /** How many `onChange` subscriptions this channel has torn down. */
  readonly disposals: { count: number };
  /** Fan a per-window map back, as main does when any window's set changes. */
  emit(entries: readonly DesktopEpicVisibilityEntry[]): void;
}

function createEpicVisibilityChannel(
  snapshotEntries: readonly DesktopEpicVisibilityEntry[],
): FakeEpicVisibilityChannel {
  let handler:
    | ((entries: readonly DesktopEpicVisibilityEntry[]) => void)
    | null = null;
  const reports: Array<readonly string[]> = [];
  const disposals = { count: 0 };
  return {
    reports,
    disposals,
    channel: {
      report: (epicIds) => {
        reports.push([...epicIds]);
        return Promise.resolve();
      },
      snapshot: () => Promise.resolve(snapshotEntries),
      onChange: (nextHandler) => {
        handler = nextHandler;
        return {
          dispose: () => {
            disposals.count += 1;
            handler = null;
          },
        };
      },
    },
    emit: (entries) => handler?.(entries),
  };
}

/**
 * The shared fake bridge plus an `epicVisibility` channel. A separate composer
 * rather than a field on `createDesktopWindowsBridge`, so the rest of this file
 * keeps exercising the capability-PROBED shape (a preload built before the
 * channel existed has no such key) instead of silently gaining one.
 */
function bridgeWithEpicVisibility(
  handle: FakeWindowsBridgeHandle,
  visibility: FakeEpicVisibilityChannel,
): DesktopWindowsBridge {
  return { ...handle.bridge, epicVisibility: visibility.channel };
}

function openEpicTabForParking(tabId: string, epicId: string): void {
  useEpicCanvasStore.getState().openEpicTabWithId(tabId, epicId, epicId);
  __syncEpicParkingOpenTabsForTests();
}

describe("<WindowsBridgeProvider /> - renderer parking's cross-window channel", () => {
  const OWN_WINDOW_ID = "window-1";
  const OTHER_WINDOW_ID = "window-2";

  beforeEach(() => {
    resetStores();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
  });

  afterEach(() => {
    cleanup();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    resetStores();
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it("pushes this window's own visible-Epic roll-up to the bridge at install", () => {
    const EPIC = "epic-provider-report";
    const VIEW = "view-provider-report";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    // Showing BEFORE the provider mounts - a restored window mounts its
    // surfaces first, so this set arrives on no visibility edge and the
    // install-time push is the only thing that can carry it.
    setEpicSurfaceVisibility(EPIC, VIEW, true);

    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows(
            bridgeWithEpicVisibility(fake, visibility),
          )}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );

      // Synchronous: the install is a layout effect and `report()` is called
      // from it directly, so `render` returning is already past it. Not behind
      // an await, so a report that only ever happened on some later edge would
      // fail here rather than pass on a flush.
      expect(visibility.reports).toHaveLength(1);
      expect(visibility.reports[0]).toContain(EPIC);

      // And a later local edge is reported too, which is what keeps main's row
      // for this window from going stale while a pane is simply left open.
      act(() => {
        setEpicSurfaceVisibility(EPIC, VIEW, false);
      });
      expect(visibility.reports).toHaveLength(2);
      expect(visibility.reports[1]).not.toContain(EPIC);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("lets the inbound map decide a real park, in both directions", async () => {
    const FOREIGN_EPIC = "epic-provider-foreign-visible";
    const LOCAL_EPIC = "epic-provider-hidden-everywhere";
    const fake = createDesktopWindowsBridge();
    // The STARTUP read: main replayed its map on the preload's sync `windowId`
    // read, long before this effect subscribed, so `snapshot()` is the only
    // route by which "window-2 is showing FOREIGN_EPIC" can reach this window.
    const visibility = createEpicVisibilityChannel([
      { windowId: OTHER_WINDOW_ID, epicIds: [FOREIGN_EPIC] },
    ]);
    vi.useFakeTimers();

    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(
          bridgeWithEpicVisibility(fake, visibility),
        )}
      >
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    // Flush the provider's own hydration AND the snapshot leg's `.then`. The
    // tabs are opened afterwards on purpose: hydration projects an empty
    // per-window snapshot onto the canvas store, which would close them.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Both hidden from birth, so both arm a park window immediately. The only
    // thing that differs between them is the cross-window map.
    act(() => {
      openEpicTabForParking("tab-provider-foreign", FOREIGN_EPIC);
      openEpicTabForParking("tab-provider-local", LOCAL_EPIC);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });

    // Both arms in ONE instance: same clock, same window, same code path -
    // the map is the whole difference.
    expect(isEpicParked(FOREIGN_EPIC)).toBe(false);
    expect(isEpicParked(LOCAL_EPIC)).toBe(true);

    // Now the live `onChange` leg, which is a second subscription and could be
    // dead while `snapshot()` works. Window 2 switches to the other Epic, and
    // THIS window's own row picks up the one it dropped - which must count for
    // nothing, since it is an echo of a fact this renderer knows first-hand.
    // The provider is the only thing that decides which id "own" means (it
    // hands `installCrossWindowEpicVisibility` the whole bridge, whose
    // `windowId` the install reads), so a provider passing the wrong window
    // would show up here as an Epic that never parks again.
    expect(fake.bridge.windowId).toBe(OWN_WINDOW_ID);
    act(() => {
      visibility.emit([
        { windowId: OWN_WINDOW_ID, epicIds: [FOREIGN_EPIC] },
        { windowId: OTHER_WINDOW_ID, epicIds: [LOCAL_EPIC] },
      ]);
    });

    // Synchronous, right after the fan-out: an Epic another window has just
    // put on screen is UNparked at once, not one window later.
    expect(isEpicParked(LOCAL_EPIC)).toBe(false);
    // And the Epic window 2 dropped is not parked yet either - it has only
    // just started its window, which is the other half of "the map decides".
    // (Its only remaining claimant is this window's OWN row, which is excluded
    // by `foreignVisibleEpics` - so what follows is a real park, not a
    // suppressed one.)
    expect(isEpicParked(FOREIGN_EPIC)).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(FOREIGN_EPIC)).toBe(true);
    expect(isEpicParked(LOCAL_EPIC)).toBe(false);
  });

  it("tears the channel down when the provider unmounts", async () => {
    const EPIC = "epic-provider-teardown";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([
      { windowId: OTHER_WINDOW_ID, epicIds: [EPIC] },
    ]);
    vi.useFakeTimers();

    const view = render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows(
          bridgeWithEpicVisibility(fake, visibility),
        )}
      >
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => {
      openEpicTabForParking("tab-provider-teardown", EPIC);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(visibility.disposals.count).toBe(0);
    expect(isEpicParked(EPIC)).toBe(false);

    act(() => {
      view.unmount();
    });

    // The subscription is gone - a renderer with no channel must not keep
    // receiving fan-outs into module state nothing owns any more.
    expect(visibility.disposals.count).toBe(1);
    // And the ANSWER is gone with it, which is the part a dispose count cannot
    // see: the teardown publishes an empty map, so the Epic window 2 was
    // showing stops being a reason not to park and starts its own window.
    expect(isEpicParked(EPIC)).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(EPIC)).toBe(true);
  });
});

// ── Renderer parking's WINDOW-level input ────────────────────────────────────
//
// The Page Visibility API is inert in a desktop window that a browser tile's
// video plane keeps rendering unseen (`backgroundThrottling` off), which keeps
// `document.visibilityState` at "visible" through minimise and hide. So main
// pushes "is this window on screen" over `windows.windowVisibility`, and the
// provider is the one place that installs it. These pins render the REAL
// provider and drive the fake
// channel the way main does - a snapshot at install and `onChange` edges - and
// observe the two things the signal exists for: the park clock and the
// cross-window claim. Manually overwriting `document.visibilityState` (the
// other parking pins) cannot see this configuration mismatch, which is how the
// first cut shipped inert on the desktop.

interface FakeWindowVisibilityChannel {
  readonly channel: NonNullable<DesktopWindowsBridge["windowVisibility"]>;
  readonly disposals: { count: number };
  readonly snapshotCalls: { count: number };
  emit(onScreen: boolean): void;
  /** Leave the NEXT snapshot unsettled until `settlePendingSnapshot`. */
  setSnapshotPending(): void;
  /** Reject the next `n` snapshots, then resolve with the configured value. */
  rejectNextSnapshots(n: number): void;
  settlePendingSnapshot(outcome: "resolve" | "reject", onScreen: boolean): void;
}

function createWindowVisibilityChannel(
  snapshotOnScreen: boolean,
): FakeWindowVisibilityChannel {
  let handler: ((onScreen: boolean) => void) | null = null;
  const disposals = { count: 0 };
  const snapshotCalls = { count: 0 };
  let pending = false;
  let rejectionsLeft = 0;
  let settle:
    | ((outcome: "resolve" | "reject", onScreen: boolean) => void)
    | null = null;
  return {
    disposals,
    snapshotCalls,
    setSnapshotPending: () => {
      pending = true;
    },
    rejectNextSnapshots: (n) => {
      rejectionsLeft = n;
    },
    settlePendingSnapshot: (outcome, onScreen) => {
      const current = settle;
      settle = null;
      current?.(outcome, onScreen);
    },
    channel: {
      snapshot: () => {
        snapshotCalls.count += 1;
        if (pending) {
          pending = false;
          return new Promise<boolean>((resolve, reject) => {
            settle = (outcome, onScreen) => {
              if (outcome === "resolve") resolve(onScreen);
              else reject(new Error("window visibility snapshot failed"));
            };
          });
        }
        if (rejectionsLeft > 0) {
          rejectionsLeft -= 1;
          return Promise.reject(new Error("window visibility snapshot failed"));
        }
        return Promise.resolve(snapshotOnScreen);
      },
      onChange: (nextHandler) => {
        handler = nextHandler;
        return {
          dispose: () => {
            disposals.count += 1;
            // Deliberately keeps `handler`: a late `emit` after dispose must
            // reach the installer, so the teardown pin exercises ITS guard
            // rather than this fake's.
          },
        };
      },
    },
    emit: (onScreen) => handler?.(onScreen),
  };
}

describe("<WindowsBridgeProvider /> - renderer parking's window visibility input", () => {
  const OWN_WINDOW_ID = "window-1";

  beforeEach(() => {
    resetStores();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    setDesktopWindowOnScreen(true);
  });

  afterEach(() => {
    cleanup();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    setDesktopWindowOnScreen(true);
    resetStores();
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it("a window minimised at install parks its on-screen epic and withdraws its cross-window claim; restore reverses both", async () => {
    const EPIC = "epic-provider-window-minimised";
    const VIEW = "view-provider-window-minimised";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    // Main says this window is NOT on screen at install - the case the
    // snapshot leg exists for (main's replay fired before this effect
    // subscribed).
    const windowVisibility = createWindowVisibilityChannel(false);
    vi.useFakeTimers();
    // A pane placed and in front, as far as the tab host knows. Without the
    // window-level input this is "visible" forever.
    setEpicSurfaceVisibility(EPIC, VIEW, true);

    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      // Before the snapshot resolves the document counts as visible, so the
      // install-time report carries the epic. The snapshot then flips the
      // gate, and the report leg re-runs on that edge with the empty set.
      expect(visibility.reports.at(-1)).toContain(EPIC);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(isDocumentVisible()).toBe(false);
      expect(visibility.reports.at(-1)).toEqual([]);

      act(() => {
        openEpicTabForParking("tab-provider-window-minimised", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(fake.bridge.windowId).toBe(OWN_WINDOW_ID);
      expect(isEpicParked(EPIC)).toBe(true);

      // Restore: main pushes `true`; the epic is unparked at once and the
      // claim goes back out.
      act(() => {
        windowVisibility.emit(true);
      });
      expect(isDocumentVisible()).toBe(true);
      expect(isEpicParked(EPIC)).toBe(false);
      expect(visibility.reports.at(-1)).toContain(EPIC);

      // Minimise again: a fresh window, not an instant park.
      act(() => {
        windowVisibility.emit(false);
      });
      expect(isEpicParked(EPIC)).toBe(false);
      expect(visibility.reports.at(-1)).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(true);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("without the channel (an older preload) the window counts as on screen and a placed pane never parks", async () => {
    const EPIC = "epic-provider-window-no-channel";
    const VIEW = "view-provider-window-no-channel";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows(
            bridgeWithEpicVisibility(fake, visibility),
          )}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        openEpicTabForParking("tab-provider-window-no-channel", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isDocumentVisible()).toBe(true);
      expect(isEpicParked(EPIC)).toBe(false);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("tears the channel down and forgets a stale 'hidden' when the provider unmounts", async () => {
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(false);
    vi.useFakeTimers();
    const view = render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows({
          ...bridgeWithEpicVisibility(fake, visibility),
          windowVisibility: windowVisibility.channel,
        })}
      >
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(isDocumentVisible()).toBe(false);
    expect(windowVisibility.disposals.count).toBe(0);

    act(() => {
      view.unmount();
    });

    expect(windowVisibility.disposals.count).toBe(1);
    // A late edge from the retired channel must not land either.
    windowVisibility.emit(false);
    expect(isDocumentVisible()).toBe(true);
  });

  it("a covered window that is then minimised parks and withdraws its claim, and a restore unparks it while Page Visibility stays hidden", async () => {
    const EPIC = "epic-provider-window-covered-then-minimised";
    const VIEW = "view-provider-window-covered-then-minimised";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(true);
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    __setBrowserDocumentHiddenForTests(true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        openEpicTabForParking(
          "tab-provider-window-covered-then-minimised",
          EPIC,
        );
      });
      act(() => {
        windowVisibility.emit(false);
      });
      expect(visibility.reports.at(-1)).toEqual([]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(true);

      act(() => {
        windowVisibility.emit(true);
      });
      expect(isEpicParked(EPIC)).toBe(false);
      expect(visibility.reports.at(-1)).toContain(EPIC);
    } finally {
      __setBrowserDocumentHiddenForTests(false);
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("without the channel, a hidden Page Visibility still parks the epic and withdraws its claim", async () => {
    const EPIC = "epic-provider-window-no-channel-hidden";
    const VIEW = "view-provider-window-no-channel-hidden";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    __setBrowserDocumentHiddenForTests(true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows(
            bridgeWithEpicVisibility(fake, visibility),
          )}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        openEpicTabForParking("tab-provider-window-no-channel-hidden", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(true);
      expect(visibility.reports.at(-1)).toEqual([]);
    } finally {
      __setBrowserDocumentHiddenForTests(false);
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it.each([
    {
      case: "never settles",
      arm: (channel: FakeWindowVisibilityChannel) => {
        channel.setSnapshotPending();
      },
    },
    {
      case: "keeps failing past the retry budget",
      arm: (channel: FakeWindowVisibilityChannel) => {
        channel.rejectNextSnapshots(RETRY_DELAYS_MS.length + 1);
      },
    },
  ])(
    "a hidden window whose startup snapshot $case follows Page Visibility: it parks and withdraws its claim until main reports",
    async ({ arm }) => {
      const EPIC = "epic-provider-window-snapshot-unanswered";
      const VIEW = "view-provider-window-snapshot-unanswered";
      const fake = createDesktopWindowsBridge();
      const visibility = createEpicVisibilityChannel([]);
      const windowVisibility = createWindowVisibilityChannel(false);
      arm(windowVisibility);
      vi.useFakeTimers();
      setEpicSurfaceVisibility(EPIC, VIEW, true);
      __setBrowserDocumentHiddenForTests(true);
      try {
        render(
          <RunnerHostProvider
            runnerHost={createRunnerHostWithWindows({
              ...bridgeWithEpicVisibility(fake, visibility),
              windowVisibility: windowVisibility.channel,
            })}
          >
            <WindowsBridgeProvider>
              <BridgeProbe onBridge={() => undefined} />
            </WindowsBridgeProvider>
          </RunnerHostProvider>,
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        act(() => {
          openEpicTabForParking(
            "tab-provider-window-snapshot-unanswered",
            EPIC,
          );
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
        });
        expect(isEpicParked(EPIC)).toBe(true);
        expect(visibility.reports.at(-1)).toEqual([]);

        // Main finally answers "on screen": it overrides the hidden document.
        act(() => {
          windowVisibility.emit(true);
        });
        expect(isEpicParked(EPIC)).toBe(false);
        expect(visibility.reports.at(-1)).toContain(EPIC);
      } finally {
        __setBrowserDocumentHiddenForTests(false);
        setEpicSurfaceVisibility(EPIC, VIEW, false);
      }
    },
  );

  it("once the provider unmounts, the on-screen answer follows Page Visibility again", async () => {
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(true);
    vi.useFakeTimers();
    __setBrowserDocumentHiddenForTests(true);
    try {
      const view = render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(isWindowOnScreen()).toBe(true);

      act(() => {
        view.unmount();
      });
      expect(isWindowOnScreen()).toBe(false);
    } finally {
      __setBrowserDocumentHiddenForTests(false);
    }
  });

  // ── The startup read is OLDER than any event that lands while it is in
  // flight ───────────────────────────────────────────────────────────────────
  //
  // Main answers the snapshot from what the window looked like when the invoke
  // arrived; an `onChange` that lands before the answer does is newer. Applying
  // the answer afterwards puts the older fact back, in BOTH directions: a late
  // `false` over a restore parks an epic the user is looking at, a late `true`
  // over a minimise un-hides one. The ordinary pins resolve the snapshot
  // immediately and so never exercise this ordering.
  it("a snapshot that resolves AFTER a newer restore event does not re-hide the window", async () => {
    const EPIC = "epic-provider-late-snapshot-false";
    const VIEW = "view-provider-late-snapshot-false";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(false);
    windowVisibility.setSnapshotPending();
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // The newer fact: the window is on screen.
      act(() => {
        windowVisibility.emit(true);
      });
      // The older fact arrives late.
      await act(async () => {
        windowVisibility.settlePendingSnapshot("resolve", false);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(isDocumentVisible()).toBe(true);
      act(() => {
        openEpicTabForParking("tab-provider-late-snapshot-false", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(false);
      expect(visibility.reports.at(-1)).toContain(EPIC);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("a snapshot that resolves AFTER a newer minimise event does not un-hide the window", async () => {
    const EPIC = "epic-provider-late-snapshot-true";
    const VIEW = "view-provider-late-snapshot-true";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(true);
    windowVisibility.setSnapshotPending();
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        windowVisibility.emit(false);
      });
      await act(async () => {
        windowVisibility.settlePendingSnapshot("resolve", true);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(isDocumentVisible()).toBe(false);
      expect(visibility.reports.at(-1)).toEqual([]);
      act(() => {
        openEpicTabForParking("tab-provider-late-snapshot-true", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(true);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  // ── A transient snapshot failure is retried, because "the next edge" never
  // comes for a window minimised at startup and left alone ──────────────
  it("retries a failed startup snapshot and reclaims a quiet minimised window without any further edge", async () => {
    const EPIC = "epic-provider-snapshot-retry";
    const VIEW = "view-provider-snapshot-retry";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(false);
    windowVisibility.rejectNextSnapshots(1);
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      // The first read failed; nothing has moved yet, and nothing ever will
      // from main's side - the window just sits minimised.
      expect(windowVisibility.snapshotCalls.count).toBe(1);
      expect(isDocumentVisible()).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
      });
      expect(windowVisibility.snapshotCalls.count).toBe(2);
      expect(isDocumentVisible()).toBe(false);
      expect(visibility.reports.at(-1)).toEqual([]);
      act(() => {
        openEpicTabForParking("tab-provider-snapshot-retry", EPIC);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });
      expect(isEpicParked(EPIC)).toBe(true);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("an event arriving while the snapshot is being retried stops the retry, and a snapshot still pending at teardown is ignored however it settles", async () => {
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    const windowVisibility = createWindowVisibilityChannel(false);
    windowVisibility.rejectNextSnapshots(1);
    vi.useFakeTimers();
    render(
      <RunnerHostProvider
        runnerHost={createRunnerHostWithWindows({
          ...bridgeWithEpicVisibility(fake, visibility),
          windowVisibility: windowVisibility.channel,
        })}
      >
        <WindowsBridgeProvider>
          <BridgeProbe onBridge={() => undefined} />
        </WindowsBridgeProvider>
      </RunnerHostProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(windowVisibility.snapshotCalls.count).toBe(1);
    // The fact arrives by the better route while the retry timer is armed.
    act(() => {
      windowVisibility.emit(false);
    });
    expect(isDocumentVisible()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] * 2);
    });
    // No second read once the fact arrived by the better route. Behavioural
    // coverage, NOT a discriminator for `snapshotLeg.cancel()` in the
    // `onChange` handler: ablating that call leaves this green, because the
    // supersession flag already makes the retried attempt return before it
    // reads. The cancel is kept for the timer it clears.
    expect(windowVisibility.snapshotCalls.count).toBe(1);
    cleanup();
    setDesktopWindowOnScreen(true);
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();

    // Second half: a snapshot still in flight when the provider unmounts.
    for (const outcome of ["resolve", "reject"] as const) {
      const late = createWindowVisibilityChannel(false);
      late.setSnapshotPending();
      const view = render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(
              createDesktopWindowsBridge(),
              createEpicVisibilityChannel([]),
            ),
            windowVisibility: late.channel,
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        view.unmount();
      });
      const timersAfterUnmount = vi.getTimerCount();
      await act(async () => {
        late.settlePendingSnapshot(outcome, false);
        // Microtasks only: the settle runs the leg's `.then`/`.catch`.
        await vi.advanceTimersByTimeAsync(0);
      });
      // The discriminator for teardown's `snapshotLeg.cancel()`:
      // a rejection after teardown must not ARM a retry timer.
      // Asserted on the timer count before the backoff elapses, because a
      // stray retry that does fire returns at `snapshotSuperseded()` before
      // it reads, leaving `snapshotCalls` unchanged - so the count below is
      // not evidence about the cancel, only this line is.
      expect(vi.getTimerCount(), `late ${outcome} armed a retry`).toBe(
        timersAfterUnmount,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] * 2);
      });
      expect(isDocumentVisible(), `late ${outcome} after teardown`).toBe(true);
      expect(late.snapshotCalls.count, `late ${outcome} retries`).toBe(1);
      cleanup();
      setDesktopWindowOnScreen(true);
      __resetEpicParkingForTests();
      __resetCrossWindowEpicVisibilityForTests();
    }
  });
});

// ── A covered macOS window keeps its epics (traycer#2355) ────────────────────
//
// Main creates every window background-throttled and keeps a window rendering
// unseen only while this renderer reports a browser tile's video plane
// (`backgroundRendering.setRequired`). Throttled, a covered window on macOS
// reports `document.visibilityState === "hidden"` while main still sees it
// shown and not minimised: painting and polling stop, but residency follows
// main, so its epics stay resident and claimed. Electron updates visibility on
// occlusion only on macOS; on every platform a window parks only once main
// reports it minimised or hidden (the window visibility pins above). The pin
// renders the REAL provider, so the demand asserted is the one main applies,
// and it hides the document only once that demand is released.

function setDocumentVisibilityState(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

const idleMediaPeer: MediaPeerFactory = () => {
  const peer: MediaPeer = {
    answerOffer: () => Promise.resolve("answer"),
    addRemoteCandidate: () => Promise.resolve(),
    getStats: () => Promise.resolve(new Map()),
    close: () => undefined,
  };
  return peer;
};

describe("<WindowsBridgeProvider /> - a covered macOS window's epics", () => {
  beforeEach(() => {
    resetStores();
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    setDesktopWindowOnScreen(true);
  });

  afterEach(() => {
    cleanup();
    setDocumentVisibilityState("visible");
    __resetEpicParkingForTests();
    __resetCrossWindowEpicVisibilityForTests();
    setDesktopWindowOnScreen(true);
    resetStores();
    window.localStorage.clear();
    vi.useRealTimers();
  });

  it("keep a covered macOS window's epics resident once no video plane keeps it rendering", async () => {
    const EPIC = "epic-provider-window-covered";
    const VIEW = "view-provider-window-covered";
    const fake = createDesktopWindowsBridge();
    const visibility = createEpicVisibilityChannel([]);
    // Covered on macOS, not minimised: main sees the window shown the whole
    // time.
    const windowVisibility = createWindowVisibilityChannel(true);
    const renderingDemand: boolean[] = [];
    vi.useFakeTimers();
    setEpicSurfaceVisibility(EPIC, VIEW, true);
    try {
      render(
        <RunnerHostProvider
          runnerHost={createRunnerHostWithWindows({
            ...bridgeWithEpicVisibility(fake, visibility),
            windowVisibility: windowVisibility.channel,
            backgroundRendering: {
              setRequired: (required: boolean) => {
                renderingDemand.push(required);
                return Promise.resolve();
              },
            },
          })}
        >
          <WindowsBridgeProvider>
            <BridgeProbe onBridge={() => undefined} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        openEpicTabForParking("tab-provider-window-covered", EPIC);
      });
      // No browser tile: the window stays throttled from install.
      expect(renderingDemand).toEqual([false]);

      // A browser tile's video plane holds the window rendering while unseen,
      // and gives it back to throttling once the plane is gone.
      const plane = acquireBrowserMediaEntry({
        key: { hostId: "h1", sessionId: "s1", tabId: "covered-window-tile" },
        createPeer: idleMediaPeer,
      });
      expect(renderingDemand).toEqual([false, true]);
      plane.release();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
      });
      expect(renderingDemand).toEqual([false, true, false]);

      // Throttled again, so covering the window on macOS hides the document:
      // rendering stops, but main still says the window is shown, so its epic
      // stays resident and claimed however long the cover lasts.
      act(() => {
        setDocumentVisibilityState("hidden");
      });
      expect(isDocumentVisible()).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS * 2);
      });
      expect(isEpicParked(EPIC)).toBe(false);
      expect(visibility.reports.at(-1)).toContain(EPIC);
    } finally {
      setEpicSurfaceVisibility(EPIC, VIEW, false);
    }
  });

  it("holds B's admitted landing projection until the renderer and installed account both bind to B", async () => {
    const main = await DesktopStateTestMain.create();
    const fake = createDesktopWindowsBridge();
    const authBefore = useAuthStore.getState();
    const accountBindingBefore = preferenceStorage.boundAccountPreferences();
    const draftId = "admitted-main-account-draft";
    const contentMarker = "synthetic admitted account content";
    main.setSignedIn("account-a", "synthetic-account-a");
    const accountAAdmission = main.admissions.current();
    main.setSignedIn("account-b", "synthetic-account-b");
    await preferenceStorage.openDesktopPreferences(main.bridge);
    const admission = main.admissions.current();
    const projection: DesktopPerWindowSnapshot = {
      ...emptyPerWindowSnapshot(),
      landingDrafts: [
        {
          id: draftId,
          content: landingDesktopContent(contentMarker),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: false,
        },
      ],
      activeLandingDraftId: draftId,
      activeRoute: `/draft/${draftId}`,
      landingAdmissionId: admission.admissionId,
      revision: 1,
    };
    const bridge: DesktopWindowsBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => Promise.resolve(projection),
      },
    };

    try {
      preferenceStorage.bindAccountPreferences({
        accountId: "account-a",
        legacyEmail: null,
      });
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-a",
          userName: "Account A",
          email: "account-a-contact",
        },
        contextMetadata: { userId: "account-a", username: "Account A" },
      });
      render(
        <RunnerHostProvider runnerHost={createRunnerHostWithWindows(bridge)}>
          <WindowsBridgeProvider>
            <HydrationProbe />
            <LandingDraftVisibilityProbe draftId={draftId} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );

      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
      });
      expect(preferenceStorage.desktopWriteAdmission()?.accountId).toBe(
        "account-b",
      );
      expect(preferenceStorage.boundAccountPreferences()?.accountId).toBe(
        "account-a",
      );
      expect(preferenceStorage.installedAccountPreferences()).toBeNull();
      expect(screen.getByTestId("account-draft-tab").textContent).toBe(
        "hidden",
      );
      expect(useLandingDraftStore.getState().drafts).toEqual([]);

      act(() => {
        const localDraftId = useLandingDraftStore.getState().createDraft(null);
        useLandingDraftStore
          .getState()
          .setDraftContent(
            localDraftId,
            landingTextContent("A-side edit"),
            null,
          );
      });
      await act(async () => {
        await expect(flushActiveDesktopPerWindowProjection()).rejects.toThrow(
          "landing projection admission changed or was refused",
        );
      });
      expect(
        fake.perWindowUpdates.filter(
          ({ landingDraftEdits }) => (landingDraftEdits?.length ?? 0) > 0,
        ),
      ).toEqual([]);

      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-b",
          userName: "Account B",
          email: "account-b-contact",
        },
        contextMetadata: { userId: "account-b", username: "Account B" },
      });
      preferenceStorage.bindAccountPreferences({
        accountId: "account-b",
        legacyEmail: null,
      });
      await waitFor(() => {
        expect(preferenceStorage.installedAccountPreferences()).toBe(
          "account-b",
        );
      });
      act(() => {
        fake.emitPerWindowSnapshot({ ...projection, revision: 2 });
      });
      await waitFor(() => {
        expect(screen.getByTestId("account-draft-tab").textContent).toBe(
          draftId,
        );
        expect(useLandingDraftStore.getState().drafts[0]?.content).toEqual(
          landingDesktopContent(contentMarker),
        );
      });

      const staleAccountAProjection: DesktopPerWindowSnapshot = {
        ...projection,
        landingDrafts: [
          {
            id: draftId,
            content: landingDesktopContent("synthetic stale account A content"),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: false,
          },
        ],
        landingAdmissionId: accountAAdmission.admissionId,
        landingDraftOwnershipChange: draftId,
        landingDraftsRestored: [draftId],
        landingDraftsRemoved: [draftId],
        landingDraftLineageOnly: true,
        landingDraftLineage: {
          [draftId]: { key: draftId, status: "retired", sequence: 1 },
        },
        revision: 3,
      };
      const editedMarker = "B edit awaiting projection";
      act(() => {
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, landingTextContent(editedMarker), null);
        fake.emitPerWindowSnapshot(staleAccountAProjection);
      });
      expect(screen.getByTestId("account-draft-tab").textContent).toBe(draftId);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.content,
      ).toEqual(landingDesktopContent(editedMarker));

      await act(async () => {
        await flushActiveDesktopPerWindowProjection();
      });
      expect(
        fake.perWindowUpdates
          .filter(
            (update) => update.landingAdmissionId === admission.admissionId,
          )
          .flatMap((update) => update.landingDraftEdits ?? [])
          .flatMap((edit) =>
            edit.kind === "set" && edit.draftId === draftId
              ? [edit.fields.content]
              : [],
          ),
      ).toContainEqual(landingDesktopContent(editedMarker));

      act(() => {
        fake.emitPerWindowSnapshot({
          ...projection,
          landingAdmissionId: admission.admissionId + 1,
          revision: 4,
        });
      });
      expect(useLandingDraftStore.getState().drafts).toEqual([]);
      expect(screen.getByTestId("account-draft-tab").textContent).toBe(
        "hidden",
      );
    } finally {
      cleanup();
      preferenceStorage.bindAccountPreferences(accountBindingBefore);
      useAuthStore.setState(authBefore, true);
      await main.close();
    }
  });

  it.each([
    "matching bind",
    "repeated bind",
    "newer navigation",
    "Clear",
    "account loss",
  ] as const)(
    "handles early neutral navigation through %s before preferences install",
    async (transition) => {
      const main = await DesktopStateTestMain.create();
      const fake = createDesktopWindowsBridge();
      const authBefore = useAuthStore.getState();
      const accountBindingBefore = preferenceStorage.boundAccountPreferences();
      const accountId = "synthetic-pending-account";
      const settings = { kind: "settings" as const, id: "settings" };
      const capabilities: DesktopPerWindowStateCapabilities = {
        schemaVersion: 2,
        features: ["tab-strip-layout-v2", "active-route-v1"],
      };
      const heldCapabilities =
        createDeferred<DesktopPerWindowStateCapabilities>();
      const delayedProjection = createDeferred<DesktopPerWindowSnapshot>();
      const delayedProjectionStarted = createDeferred<void>();
      const delayedProjectionReturned = createDeferred<void>();
      let holdNextProjection = false;
      let projectionReads = 0;
      let snapshot: DesktopPerWindowSnapshot = {
        ...emptyPerWindowSnapshot(),
        revision: 1,
        landingRoutePending: true,
        activeRoute: "/settings/general",
        tabStripLayout: {
          version: 2,
          items: [{ kind: "tab", id: "settings-item", ref: settings }],
          activeItemId: "settings-item",
          systemTabs: {
            history: null,
            settings: {
              id: "settings",
              kind: "settings",
              name: "Settings",
              lastPath: "/settings/general",
            },
          },
        },
      };
      const bridge: DesktopWindowsBridge = {
        ...fake.bridge,
        perWindowState: {
          ...fake.bridge.perWindowState,
          get: () => {
            projectionReads += 1;
            if (!holdNextProjection) return Promise.resolve(snapshot);
            holdNextProjection = false;
            delayedProjectionStarted.resolve();
            return delayedProjection.promise.then((value) => {
              delayedProjectionReturned.resolve();
              return value;
            });
          },
          capabilities: () =>
            transition === "newer navigation" || transition === "repeated bind"
              ? heldCapabilities.promise
              : Promise.resolve(capabilities),
          update: () =>
            Promise.resolve({ revision: snapshot.revision ?? 0, capabilities }),
        },
      };

      try {
        main.setSignedIn(accountId, "Synthetic account");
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
        main.bridge.holdNextLoad = true;
        preferenceStorage.bindAccountPreferences({
          accountId,
          legacyEmail: null,
        });
        await main.bridge.waitForHeldLoadCount(1);
        expect(preferenceStorage.installedAccountPreferences()).toBeNull();

        if (transition === "repeated bind") {
          const warmBridge: DesktopWindowsBridge = {
            ...bridge,
            perWindowState: {
              ...bridge.perWindowState,
              capabilities: () => Promise.resolve(capabilities),
            },
          };
          const warmup = render(
            <RunnerHostProvider
              runnerHost={createRunnerHostWithWindows(warmBridge)}
            >
              <WindowsBridgeProvider>
                <HydrationProbe />
              </WindowsBridgeProvider>
            </RunnerHostProvider>,
          );
          await waitFor(() => {
            expect(screen.getByTestId("hydration-state").textContent).toBe(
              "hydrated",
            );
          });
          warmup.unmount();
        }

        render(
          <RunnerHostProvider runnerHost={createRunnerHostWithWindows(bridge)}>
            <WindowsBridgeProvider>
              <HydrationProbe />
            </WindowsBridgeProvider>
          </RunnerHostProvider>,
        );
        await waitFor(() => {
          if (
            transition === "newer navigation" ||
            transition === "repeated bind"
          )
            expect(desktopLandingRoutePending()).toBe(true);
          else
            expect(screen.getByTestId("hydration-state").textContent).toBe(
              "hydrated",
            );
        });

        let privateDraftId = "";
        act(() => {
          privateDraftId = useLandingDraftStore.getState().createDraft(null);
          useTabsStore.setState({
            items: [
              {
                kind: "split",
                id: "live-settings-split",
                left: { kind: "tab", ref: settings },
                right: {
                  kind: "tab",
                  ref: { kind: "draft", id: privateDraftId },
                },
                focusedSide: "left",
                routeBackingSide: "left",
                leftRatio: 0.4,
              },
            ],
            activeItemId: "live-settings-split",
            activationHistory: [
              settings,
              { kind: "draft", id: privateDraftId },
            ],
            systemTabs: {
              history: null,
              settings: {
                id: "settings",
                kind: "settings",
                name: "Settings",
                lastPath: "/settings/general",
              },
            },
          });
          noteDesktopStartupNavigation();
        });

        const initialAdmission = main.admissions.current();
        snapshot = {
          ...snapshot,
          revision: 2,
          landingAdmissionId:
            initialAdmission.writeAdmissionId ?? initialAdmission.admissionId,
          landingAccountChanged: true,
        };
        act(() => fake.emitPerWindowSnapshot(snapshot));
        if (transition === "repeated bind") {
          expect(useTabsStore.getState().items).not.toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "live-settings-split" }),
            ]),
          );
          snapshot = { ...snapshot, revision: 3 };
          act(() => fake.emitPerWindowSnapshot(snapshot));
          snapshot = { ...snapshot, revision: 4, landingRoutePending: false };
          const heldLoad = main.bridge.heldLoads.at(0);
          if (heldLoad === undefined)
            throw new Error("preference load was not held");
          main.bridge.releaseLoad(heldLoad.requestId);
          await waitFor(() => {
            expect(preferenceStorage.installedAccountPreferences()).toBe(
              accountId,
            );
            expect(projectionReads).toBeGreaterThan(1);
            expect(desktopLandingRoutePending()).toBe(false);
          });
          heldCapabilities.resolve(capabilities);
          await waitFor(() => {
            expect(screen.getByTestId("hydration-state").textContent).toBe(
              "hydrated",
            );
            expect(getTabSplitCompatibility().supported).toBe(true);
            expect(useTabsStore.getState().activeItemId).toBe(
              "live-settings-split",
            );
            expect(desktopLandingRoutePending()).toBe(false);
          });
          expect(useTabsStore.getState().items).toEqual([
            expect.objectContaining({
              id: "live-settings-split",
              left: { kind: "tab", ref: settings },
              right: { kind: "empty" },
              leftRatio: 0.4,
            }),
          ]);
          expect(consumeDesktopRestoredRoute()).toBeNull();
          return;
        }
        if (transition === "newer navigation") {
          act(() => {
            useTabsStore.setState({
              items: [
                {
                  kind: "split",
                  id: "newer-settings-split",
                  left: { kind: "tab", ref: settings },
                  right: { kind: "empty" },
                  focusedSide: "right",
                  routeBackingSide: "left",
                  leftRatio: 0.7,
                },
              ],
              activeItemId: "newer-settings-split",
              activationHistory: [settings],
            });
            noteDesktopStartupNavigation();
            heldCapabilities.resolve(capabilities);
          });
          await waitFor(() => {
            expect(screen.getByTestId("hydration-state").textContent).toBe(
              "hydrated",
            );
            expect(getTabSplitCompatibility().supported).toBe(true);
            expect(useTabsStore.getState().activeItemId).toBe(
              "newer-settings-split",
            );
            expect(useTabsStore.getState().items).toEqual([
              expect.objectContaining({
                id: "newer-settings-split",
                focusedSide: "right",
                routeBackingSide: "left",
                leftRatio: 0.7,
              }),
            ]);
          });
          return;
        }
        expect(useTabsStore.getState().activeItemId).toBe(
          "live-settings-split",
        );

        if (transition !== "matching bind") {
          if (transition === "Clear") {
            main.bridge.holdNextLoad = true;
            const cleared = await preferenceStorage.requestDesktopClear();
            expect(cleared).not.toBeNull();
            preferenceStorage.applyDesktopClear(cleared);
            await main.bridge.waitForHeldLoadCount(2);
            expect(preferenceStorage.installedAccountPreferences()).toBeNull();
          } else {
            holdNextProjection = true;
            const heldLoad = main.bridge.heldLoads.at(0);
            if (heldLoad === undefined)
              throw new Error("preference load was not held");
            main.bridge.releaseLoad(heldLoad.requestId);
            await delayedProjectionStarted.promise;
            main.setSignedOut();
            useAuthStore.setState({
              status: "signed-out",
              profile: null,
              contextMetadata: null,
            });
          }
          const delayedSnapshot: DesktopPerWindowSnapshot = {
            ...snapshot,
            revision: 3,
            tabStripLayout: {
              version: 2,
              items: [
                {
                  kind: "split",
                  id: "stale-response-split",
                  left: { kind: "tab", ref: settings },
                  right: { kind: "empty" },
                  focusedSide: "right",
                  routeBackingSide: "left",
                  leftRatio: 0.7,
                },
              ],
              activeItemId: "stale-response-split",
              systemTabs: {
                history: null,
                settings: {
                  id: "settings",
                  kind: "settings",
                  name: "Settings",
                  lastPath: "/settings/general",
                },
              },
            },
          };
          snapshot = {
            ...snapshot,
            revision: 3,
            landingAccountChanged: true,
            landingAdmissionId: undefined,
            landingClearRevision: main.service.publishedClearRevision(),
          };
          act(() => fake.emitPerWindowSnapshot(snapshot));
          if (transition === "account loss") {
            await act(async () => {
              delayedProjection.resolve(delayedSnapshot);
              await delayedProjectionReturned.promise;
            });
            expect(useTabsStore.getState().items).not.toEqual(
              expect.arrayContaining([
                expect.objectContaining({ id: "stale-response-split" }),
              ]),
            );
          }
          expect(useTabsStore.getState().items).not.toEqual(
            expect.arrayContaining([
              expect.objectContaining({ id: "live-settings-split" }),
            ]),
          );
          expect(useLandingDraftStore.getState().drafts).toEqual([]);
          if (transition === "Clear") {
            const admission = main.admissions.current();
            snapshot = {
              ...snapshot,
              revision: 4,
              landingAdmissionId:
                admission.writeAdmissionId ?? admission.admissionId,
            };
            act(() => fake.emitPerWindowSnapshot(snapshot));
            expect(useTabsStore.getState().items).not.toEqual(
              expect.arrayContaining([
                expect.objectContaining({ id: "live-settings-split" }),
              ]),
            );
          }
          return;
        }

        expect(useTabsStore.getState().items).toEqual([
          expect.objectContaining({
            id: "live-settings-split",
            left: { kind: "tab", ref: settings },
            right: { kind: "empty" },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.4,
          }),
        ]);
        expect(useTabsStore.getState().activationHistory).toEqual([settings]);
        expect(useLandingDraftStore.getState().drafts).toEqual([]);

        snapshot = { ...snapshot, revision: 3, landingRoutePending: false };
        const heldLoad = main.bridge.heldLoads.at(0);
        if (heldLoad === undefined)
          throw new Error("preference load was not held");
        main.bridge.releaseLoad(heldLoad.requestId);
        await waitFor(() => {
          expect(preferenceStorage.installedAccountPreferences()).toBe(
            accountId,
          );
          expect(useTabsStore.getState().activeItemId).toBe(
            "live-settings-split",
          );
          expect(desktopLandingRoutePending()).toBe(false);
        });
        expect(consumeDesktopRestoredRoute()).toBeNull();
      } finally {
        heldCapabilities.resolve(capabilities);
        delayedProjection.resolve(snapshot);
        for (const held of [...main.bridge.heldLoads])
          main.bridge.releaseLoad(held.requestId);
        cleanup();
        preferenceStorage.bindAccountPreferences(accountBindingBefore);
        useAuthStore.setState(authBefore, true);
        await main.close();
      }
    },
  );

  it("reads B's admitted projection again when the first read after B binds fails", async () => {
    const main = await DesktopStateTestMain.create();
    const fake = createDesktopWindowsBridge();
    const authBefore = useAuthStore.getState();
    const accountBindingBefore = preferenceStorage.boundAccountPreferences();
    const draftId = "admitted-after-failed-read";
    main.setSignedIn("account-b", "synthetic-account-b");
    await preferenceStorage.openDesktopPreferences(main.bridge);
    const admission = main.admissions.current();
    const projection: DesktopPerWindowSnapshot = {
      ...emptyPerWindowSnapshot(),
      landingDrafts: [
        {
          id: draftId,
          content: landingDesktopContent(
            "synthetic content after a failed read",
          ),
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: false,
        },
      ],
      activeLandingDraftId: draftId,
      activeRoute: `/draft/${draftId}`,
      landingAdmissionId: admission.admissionId,
      revision: 1,
    };
    let failNextRead = false;
    const bridge: DesktopWindowsBridge = {
      ...fake.bridge,
      perWindowState: {
        ...fake.bridge.perWindowState,
        get: () => {
          if (!failNextRead) return Promise.resolve(projection);
          failNextRead = false;
          return Promise.reject(new Error("synthetic read failure"));
        },
      },
    };

    try {
      preferenceStorage.bindAccountPreferences({
        accountId: "account-a",
        legacyEmail: null,
      });
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-a",
          userName: "Account A",
          email: "account-a-contact",
        },
        contextMetadata: { userId: "account-a", username: "Account A" },
      });
      render(
        <RunnerHostProvider runnerHost={createRunnerHostWithWindows(bridge)}>
          <WindowsBridgeProvider>
            <HydrationProbe />
            <LandingDraftVisibilityProbe draftId={draftId} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
      });
      expect(screen.getByTestId("account-draft-tab").textContent).toBe(
        "hidden",
      );

      failNextRead = true;
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "account-b",
          userName: "Account B",
          email: "account-b-contact",
        },
        contextMetadata: { userId: "account-b", username: "Account B" },
      });
      preferenceStorage.bindAccountPreferences({
        accountId: "account-b",
        legacyEmail: null,
      });

      await waitFor(() => {
        expect(screen.getByTestId("account-draft-tab").textContent).toBe(
          draftId,
        );
      });
      expect(failNextRead).toBe(false);
    } finally {
      cleanup();
      preferenceStorage.bindAccountPreferences(accountBindingBefore);
      useAuthStore.setState(authBefore, true);
      await main.close();
    }
  });

  it("keeps a live edit and its owed projection through a same-account view renewal while preferences reload", async () => {
    const main = await DesktopStateTestMain.create();
    const diskPath = join(main.directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const windowId = main.bridge.windowId;
    const accountId = "synthetic-view-renewal-account";
    const draftId = "live-draft-during-view-renewal";
    const originalText = "saved before view renewal";
    const editedText = "edited while preference reload is held";
    const authBefore = useAuthStore.getState();
    const accountBindingBefore = preferenceStorage.boundAccountPreferences();
    const disk = new DesktopStateStore({ filePath: diskPath, logger });
    let stopAccounts: (() => void) | null = null;
    let stopWindowEvents: (() => void) | null = null;
    const heldProjectionPatch = createDeferred<DesktopPerWindowStatePatch>();
    let holdNextProjection = false;
    const updateStarted = createDeferred<void>();
    const releaseUpdate = createDeferred<void>();
    const sentPatches: DesktopPerWindowStatePatch[] = [];

    try {
      await disk.load();
      disk.bindClearFence(main.service);
      const perWindow = new PerWindowState(disk);
      stopAccounts = perWindow.followAccounts(main.admissions);
      main.attachSavedLandingWindows(perWindow, disk);

      main.setSignedIn(accountId, "Synthetic account");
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
      preferenceStorage.bindAccountPreferences({
        accountId,
        legacyEmail: null,
      });
      await waitFor(() => {
        expect(preferenceStorage.installedAccountPreferences()).toBe(accountId);
      });

      const initialAdmission = main.admissions.current();
      const initialWriteAdmission =
        initialAdmission.writeAdmissionId ?? initialAdmission.admissionId;
      expect(
        main.admissions.bind(
          windowId,
          initialAdmission.admissionId,
          accountId,
          initialAdmission.clearRevision ?? 0,
        ),
      ).toBe(true);
      expect(
        await perWindow.bindLandingAccount(
          windowId,
          accountId,
          initialAdmission.admissionId,
        ),
      ).toBe(true);
      await perWindow.update(windowId, {
        landingAdmissionId: initialWriteAdmission,
        landingDrafts: [
          {
            id: draftId,
            content: landingDesktopContent(originalText),
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: false,
          },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });
      await disk.flush();
      const initialProjection = perWindow.landingProjection(windowId);
      expect(main.admissions.current().accountId).toBe(accountId);
      expect(
        main.admissions.canWrite(
          windowId,
          accountId,
          initialAdmission.admissionId,
        ),
      ).toBe(true);
      expect(useAuthStore.getState().profile?.userId).toBe(accountId);
      expect(preferenceStorage.boundAccountPreferences()?.accountId).toBe(
        accountId,
      );
      expect(preferenceStorage.desktopWriteAdmission()?.accountId).toBe(
        accountId,
      );
      expect(initialProjection).toMatchObject({
        landingAdmissionId: initialWriteAdmission,
        landingDrafts: [
          { id: draftId, content: landingDesktopContent(originalText) },
        ],
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
      });

      const fake = createDesktopWindowsBridge();
      const bridge: DesktopWindowsBridge = {
        ...fake.bridge,
        authSession: {
          ...fake.bridge.authSession,
          get: () =>
            Promise.resolve({
              status: "signed-in",
              token: "synthetic-renderer-token",
              profile: {
                userId: accountId,
                userName: "Synthetic account",
                email: "Synthetic identity",
              },
              credentialVersion: 0,
            }),
        },
        perWindowState: {
          ...fake.bridge.perWindowState,
          get: () => Promise.resolve(perWindow.landingProjection(windowId)),
          update: async (patch) => {
            sentPatches.push(patch);
            if (holdNextProjection) {
              holdNextProjection = false;
              heldProjectionPatch.resolve(patch);
              updateStarted.resolve(undefined);
              await releaseUpdate.promise;
            }
            return perWindow.update(windowId, patch);
          },
          onChange: (handler) => {
            const listener: Parameters<typeof perWindow.on>[1] = (change) => {
              if (change.windowId === windowId) handler(change.snapshot);
            };
            perWindow.on("change", listener);
            return {
              dispose: () => perWindow.off("change", listener),
            };
          },
        },
      };

      render(
        <RunnerHostProvider runnerHost={createRunnerHostWithWindows(bridge)}>
          <WindowsBridgeProvider>
            <HydrationProbe />
            <LandingDraftVisibilityProbe draftId={draftId} />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
      await waitFor(() => {
        expect(screen.getByTestId("hydration-state").textContent).toBe(
          "hydrated",
        );
        expect(screen.getByTestId("account-draft-tab").textContent).toBe(
          draftId,
        );
      });
      expect(preferenceStorage.installedAccountPreferences()).toBe(accountId);

      holdNextProjection = true;
      act(() => {
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, landingTextContent(editedText), null);
      });
      const owedEdit = flushActiveDesktopPerWindowProjection();
      owedEdit.catch(() => undefined);
      await updateStarted.promise;
      const capturedPatch = await heldProjectionPatch.promise;
      expect(capturedPatch.landingAdmissionId).toBe(initialWriteAdmission);
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(landingTextContent(editedText));

      main.bridge.holdNextLoad = true;
      main.admissions.renewAccountView();
      await main.bridge.waitForHeldLoadCount(1);
      expect(preferenceStorage.installedAccountPreferences()).toBeNull();
      expect(preferenceStorage.desktopWriteAdmission()?.accountId).toBe(
        accountId,
      );

      const renewedAdmission = main.admissions.current();
      expect(renewedAdmission.writeAdmissionId).toBe(initialWriteAdmission);
      expect(
        main.admissions.bind(
          windowId,
          renewedAdmission.admissionId,
          accountId,
          renewedAdmission.clearRevision ?? 0,
        ),
      ).toBe(true);
      const mainEvent = createDeferred<DesktopPerWindowSnapshot>();
      const observeMainEvent: Parameters<typeof perWindow.on>[1] = (change) => {
        if (
          change.windowId === windowId &&
          change.origin === "landing-restore" &&
          change.snapshot.landingAdmissionId === initialWriteAdmission
        )
          mainEvent.resolve(change.snapshot);
      };
      perWindow.on("change", observeMainEvent);
      stopWindowEvents = () => perWindow.off("change", observeMainEvent);
      expect(
        await perWindow.bindLandingAccount(
          windowId,
          accountId,
          renewedAdmission.admissionId,
        ),
      ).toBe(true);
      const renewedMainSnapshot = await mainEvent.promise;
      expect(renewedMainSnapshot.landingAdmissionId).toBe(
        initialWriteAdmission,
      );
      expect(renewedMainSnapshot.landingDrafts).toMatchObject([
        { id: draftId, content: landingDesktopContent(originalText) },
      ]);
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(landingTextContent(editedText));

      const heldLoad = main.bridge.heldLoads.at(0);
      if (heldLoad === undefined)
        throw new Error("preference reload was not held");
      main.bridge.releaseLoad(heldLoad.requestId);
      await waitFor(() => {
        expect(preferenceStorage.installedAccountPreferences()).toBe(accountId);
      });

      releaseUpdate.resolve(undefined);
      await owedEdit;
      await flushActiveDesktopPerWindowProjection();
      await disk.flush();
      expect(
        sentPatches.filter(
          ({ landingDraftEdits }) => (landingDraftEdits?.length ?? 0) > 0,
        ),
      ).toHaveLength(1);
      expect(capturedPatch.landingDraftEdits).toMatchObject([
        {
          kind: "set",
          draftId,
          fields: { content: landingDesktopContent(editedText) },
        },
      ]);
      expect(
        perWindow.get(windowId).landingDrafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(landingDesktopContent(editedText));
      expect(
        useLandingDraftStore.getState().drafts.find(({ id }) => id === draftId)
          ?.content,
      ).toEqual(landingTextContent(editedText));
    } finally {
      releaseUpdate.resolve(undefined);
      for (const load of [...main.bridge.heldLoads])
        main.bridge.releaseLoad(load.requestId);
      stopWindowEvents?.();
      stopAccounts?.();
      cleanup();
      preferenceStorage.bindAccountPreferences(accountBindingBefore);
      useAuthStore.setState(authBefore, true);
      await disk.flush();
      await main.close();
    }
  });
});

function resetStores(): void {
  setEpicCanvasDesktopProjectionBridge(null);
  setLandingDraftDesktopProjectionBridge(null);
  setActiveDesktopPerWindowProjectionBridge(null);
  setDesktopEpicOwnershipBridge(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetLandingDraftsForTests();
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
}
