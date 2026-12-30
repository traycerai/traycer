import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { EpicCanvasPersistLifecycleBridge } from "@/providers/epic-canvas-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  setEpicCanvasBrowserPersistenceHydrating,
  setEpicCanvasBrowserPersistenceStorage,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { openTile } from "@/stores/epics/canvas/actions";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { serializeEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { epicCanvasKey } from "@/lib/persist";
import {
  SAVED_BOT_MARK,
  savedCanvasWithMark,
  savedMarkOf,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { DesktopJsonValue } from "@/lib/windows/types";

/**
 * Real Zustand persist and the real bridge over a controlled storage: a read
 * stays pending until the test settles it, and every write is recorded.
 */
const control = vi.hoisted(() => ({
  reads: new Map<
    string,
    { promise: Promise<string | null>; resolve: (value: string | null) => void }
  >(),
  writes: [] as Array<{ name: string; value: string }>,
  removes: [] as string[],
  hydrated: false,
  trace: [] as string[],
}));

vi.mock("@/stores/epics/canvas/canvas-browser-storage", () => ({
  createCanvasBrowserStorage: () => ({
    getItem: (name: string) =>
      control.reads.get(name)?.promise ?? Promise.resolve(null),
    setItem: (name: string, value: string) => {
      control.writes.push({ name, value });
    },
    removeItem: (name: string) => {
      control.removes.push(name);
    },
  }),
}));

vi.mock("@/lib/tab-sync/browser-canvas-hydration", () => ({
  isBrowserCanvasHydrated: () => control.hydrated,
  markBrowserCanvasHydrated: () => {
    control.hydrated = true;
    control.trace.push("hydrated");
  },
  markBrowserCanvasHydrating: () => {
    control.hydrated = false;
    control.trace.push("hydrating");
  },
}));

vi.mock("@/lib/tab-recovery/history", () => ({
  configureTabRecoveryHistory: () => Promise.resolve(),
}));

vi.mock("@/lib/runner-error-toast", () => ({
  toastFromRunnerErrorWithOptions: vi.fn(),
}));

const ALICE_EMAIL = "alice@example.com";
const BOB_EMAIL = "bob@example.com";
const ALICE_KEY = epicCanvasKey(`user:${ALICE_EMAIL}`);
const BOB_KEY = epicCanvasKey(`user:${BOB_EMAIL}`);

function holdRead(name: string): (value: string | null) => void {
  let resolve: (value: string | null) => void = () => undefined;
  const promise = new Promise<string | null>((settle) => {
    resolve = settle;
  });
  control.reads.set(name, { promise, resolve });
  return resolve;
}

function signIn(email: string): void {
  const userId = `user:${email}`;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: email, email },
    contextMetadata: { userId, username: email },
    signedOutCause: null,
    namedRetirementAccountId: null,
  });
}

/**
 * A sign-out retires only the account it names; a signed-out status with no
 * name is held and retires nothing. `setSignedOut` names the profile's account.
 */
function signOut(): void {
  useAuthStore.getState().setSignedOut();
}

/**
 * The launch default: signed out, naming no account. A case starts from it
 * whatever the case before it did.
 */
function resetAuthToLaunchDefault(): void {
  useAuthStore.getState().setSignedOutUnclassified();
}

function savedLayout(
  epicId: string,
  tabId: string,
  canvas: DesktopJsonValue | null,
): string {
  return JSON.stringify({
    version: 1,
    state: {
      tabsById: {
        [tabId]: {
          tabId,
          epicId,
          name: tabId,
          canvas: { root: null, activeGroupId: null },
          lastSeenAt: 1,
        },
      },
      canvasByTabId: canvas === null ? {} : { [tabId]: canvas },
      openTabOrder: [tabId],
      activeTabId: tabId,
      mostRecentTabIdByEpicId: { [epicId]: tabId },
      artifactTreeByEpicId: { [epicId]: [] },
    },
  });
}

/**
 * The promise each real `persist.rehydrate()` call returned, by the saved-layout
 * key it was reading. The bridge starts a rehydration right after pointing the
 * store at the account's key, so the key is read at call time.
 */
const rehydrations = new Map<string, Promise<void>>();

function trackRehydrations(): void {
  const persist = useEpicCanvasStore.persist;
  const rehydrate = persist.rehydrate.bind(persist);
  // Hands the bridge the very promise it records, so a test awaiting it runs
  // after the bridge's own continuation on that rehydration.
  vi.spyOn(persist, "rehydrate").mockImplementation(() => {
    const key = persist.getOptions().name ?? "";
    const running = Promise.resolve(rehydrate());
    rehydrations.set(key, running);
    return running;
  });
}

/** Settles a held read, then waits for that account's whole rehydration chain to finish. */
async function resolveAndSettle(
  key: string,
  resolve: (value: string | null) => void,
  layout: string | null,
): Promise<void> {
  const running = rehydrations.get(key);
  if (running === undefined) throw new Error(`No rehydration read ${key}.`);
  await act(async () => {
    resolve(layout);
    await running;
  });
}

function renderBridge() {
  return render(
    <EpicCanvasPersistLifecycleBridge>
      <div />
    </EpicCanvasPersistLifecycleBridge>,
  );
}

beforeEach(() => {
  rehydrations.clear();
  trackRehydrations();
  control.reads.clear();
  control.writes.length = 0;
  control.removes.length = 0;
  control.trace.length = 0;
  control.hydrated = false;
  resetAuthToLaunchDefault();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  resetAuthToLaunchDefault();
  setEpicCanvasBrowserPersistenceStorage(null);
  setEpicCanvasBrowserPersistenceHydrating(false);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
});

describe("browser canvas hydration through the lifecycle bridge", () => {
  it("never applies a slow account's layout after the next account has begun, nor opens readiness for it", async () => {
    const resolveAlice = holdRead(ALICE_KEY);
    const resolveBob = holdRead(BOB_KEY);
    renderBridge();
    await waitFor(() => expect(control.hydrated).toBe(true));

    act(() => {
      signIn(ALICE_EMAIL);
    });
    await waitFor(() => expect(control.hydrated).toBe(false));
    act(() => {
      signIn(BOB_EMAIL);
    });

    await resolveAndSettle(
      ALICE_KEY,
      resolveAlice,
      savedLayout("epic-alice", "tab-alice", null),
    );

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(control.hydrated).toBe(false);

    resolveBob(savedLayout("epic-bob", "tab-bob", null));
    await waitFor(() => expect(control.hydrated).toBe(true));
    const state = useEpicCanvasStore.getState();
    expect(Object.keys(state.tabsById)).toEqual(["tab-bob"]);
    expect(state.activeTabId).toBe("tab-bob");
  });

  it("keeps the canvas empty when the account signs out before its saved layout arrives", async () => {
    const resolveAlice = holdRead(ALICE_KEY);
    renderBridge();
    await waitFor(() => expect(control.hydrated).toBe(true));
    act(() => {
      signIn(ALICE_EMAIL);
    });
    await waitFor(() => expect(control.hydrated).toBe(false));

    act(() => {
      signOut();
    });
    await waitFor(() => expect(control.hydrated).toBe(true));
    await resolveAndSettle(
      ALICE_KEY,
      resolveAlice,
      savedLayout("epic-alice", "tab-alice", null),
    );

    const state = useEpicCanvasStore.getState();
    expect(state.openTabOrder).toEqual([]);
    expect(state.tabsById).toEqual({});
    expect(useEpicCanvasStore.persist.getOptions().name).toBe(
      epicCanvasKey(null),
    );
    expect(control.hydrated).toBe(true);
  });

  it("writes nothing while a saved layout is pending, across a reset and an account change", async () => {
    const resolveAlice = holdRead(ALICE_KEY);
    const resolveBob = holdRead(BOB_KEY);
    renderBridge();
    await waitFor(() => expect(control.hydrated).toBe(true));
    control.writes.length = 0;

    act(() => {
      signIn(ALICE_EMAIL);
    });
    act(() => {
      signIn(BOB_EMAIL);
    });
    await resolveAndSettle(
      ALICE_KEY,
      resolveAlice,
      savedLayout("epic-alice", "tab-alice", null),
    );
    resolveBob(savedLayout("epic-bob", "tab-bob", null));
    await waitFor(() => expect(control.hydrated).toBe(true));

    expect(control.writes).toEqual([]);
  });

  it("restores a pinned HTML version with its manifest exactly as it was saved", async () => {
    const pinned: EpicArtifactRef = {
      id: "page-1",
      instanceId: "inst-1",
      type: "html",
      name: "Page",
      hostId: "host-1",
      htmlVersion: {
        manifest: {
          files: {
            "index.html": {
              sha256: "a".repeat(64),
              byteLength: 12,
              mediaType: "text/html",
            },
            "css/site.css": {
              sha256: "b".repeat(64),
              byteLength: 7,
              mediaType: "text/css",
            },
          },
          capturedAt: 1_700_000_000_000,
        },
        entryPath: "index.html",
        versionNumber: 4,
      },
    };
    const canvas = serializeEpicCanvasState(
      openTile(createEmptyCanvas(), pinned, false, null),
    );
    holdRead(ALICE_KEY)(savedLayout("epic-alice", "tab-alice", canvas));
    renderBridge();
    await waitFor(() => expect(control.hydrated).toBe(true));

    act(() => {
      signIn(ALICE_EMAIL);
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().activeTabId).toBe("tab-alice"),
    );
    const restored =
      useEpicCanvasStore.getState().canvasByTabId["tab-alice"]
        ?.tilesByInstanceId["inst-1"];
    expect(restored).toMatchObject({ htmlVersion: pinned.htmlVersion });
    expect(JSON.stringify(restored)).toContain(
      JSON.stringify(pinned.htmlVersion?.manifest),
    );
    expect(control.writes).toEqual([]);
  });

  it("gives a tab's remembered mark to the account that saved it, and to no other", async () => {
    const tile: EpicArtifactRef = {
      id: "chat-1",
      instanceId: "inst-chat",
      type: "chat",
      name: "Chat",
      hostId: "host-1",
    };
    holdRead(ALICE_KEY)(
      savedLayout("epic-1", "tab-1", savedCanvasWithMark(tile, SAVED_BOT_MARK)),
    );
    holdRead(BOB_KEY)(
      savedLayout("epic-1", "tab-1", savedCanvasWithMark(tile, undefined)),
    );
    renderBridge();
    await waitFor(() => expect(control.hydrated).toBe(true));
    const heldMark = () =>
      savedMarkOf(
        useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.tilesByInstanceId[
          tile.instanceId
        ],
      );
    const switchTo = async (email: string, key: string) => {
      act(() => {
        signIn(email);
      });
      await act(async () => {
        await rehydrations.get(key);
      });
    };

    await switchTo(ALICE_EMAIL, ALICE_KEY);
    expect(heldMark()).toMatchObject({ kind: "bot" });
    act(() => {
      signOut();
    });
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().canvasByTabId).toEqual({}),
    );
    await switchTo(BOB_EMAIL, BOB_KEY);
    expect(heldMark()).toBeUndefined();
    await switchTo(ALICE_EMAIL, ALICE_KEY);
    expect(heldMark()).toMatchObject({ kind: "bot" });
  });
});
