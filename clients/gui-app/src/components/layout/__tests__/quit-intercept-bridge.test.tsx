import { parseEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import { INERT_ARTIFACT_RECORDS } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  QuitInterceptBridge,
  __parseQuitSnapshotForTests,
} from "@/components/layout/bridges/quit-intercept-bridge";
import {
  createDesktopPerWindowProjectionBridge,
  setActiveDesktopPerWindowProjectionBridge,
  type DesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import {
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { appLogger } from "@/lib/logger";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  EMPTY_CHATS_SLICE,
  EMPTY_RECORD_STAND_INS,
} from "@/stores/epics/open-epic/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { indexedDbFileEditRecoveryJournal } from "@/lib/workspace/file-edit-recovery-store";
import { fileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  clearOpeningSends,
  dropOpeningSend,
  holdOpeningText,
  recordOpeningSend,
  showOpeningNewBot,
} from "@/stores/sandboxes/opening-send-store";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";

interface RunnerHostOnWindow {
  runnerHost?: unknown;
}
type HandleStore = OpenEpicStoreHandle["store"];
type QuitDecision = "proceed" | "userConfirmedDiscard" | "userCancelled";
type QuitDecisionPayload =
  | QuitDecision
  | { readonly requestId: string; readonly decision: QuitDecision };

/**
 * Minimal state slice exercised by the quit-intercept bridge and the
 * registry's `getUnsyncedEdits()` aggregator. Everything else defaults to
 * values that will never be read in this test.
 */
interface FakeSessionState {
  isDirty: boolean;
  unsyncedQueueSize: number;
  // Read by the registry's eligibility key on every session it materializes
  // (the cap's data-loss gate is `isDirty` + these two), so a fake that omits
  // it fails inside the registry rather than in anything this suite asserts.
  writeCommands: readonly never[];
  hostTransportStatus: "open";
  snapshotMeta: { epicLight: { title: string } | null } | null;
  // Read when one session replaces another: the successor takes over the rows
  // the outgoing one was showing.
  chats: OpenEpicState["chats"];
  recordStandIns: OpenEpicState["recordStandIns"];
  carryProvisionalRecords: () => void;
  discardUnsyncedEdits: () => void;
}

interface FakeHandle extends OpenEpicStoreHandle {
  setDirty(isDirty: boolean, queueSize: number): void;
  discardCalls: number;
}

function buildHandle(epicId: string, title: string): FakeHandle {
  const doc = new Y.Doc();
  doc.getMap("epic").set("title", title);
  const subscribers = new Set<() => void>();
  const state: FakeSessionState = {
    isDirty: false,
    unsyncedQueueSize: 0,
    writeCommands: [],
    hostTransportStatus: "open",
    snapshotMeta: { epicLight: { title } },
    chats: EMPTY_CHATS_SLICE,
    recordStandIns: EMPTY_RECORD_STAND_INS,
    carryProvisionalRecords: () => undefined,
    discardUnsyncedEdits: () => {
      handle.discardCalls += 1;
      state.isDirty = false;
      state.unsyncedQueueSize = 0;
      for (const s of subscribers) s();
    },
  };
  const storeCallable = (_selector: unknown): unknown => state;
  const storeBase: unknown = Object.assign(storeCallable, {
    getState: () => state as never,
    setState: () => undefined,
    subscribe: (listener: () => void) => {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    getInitialState: () => state as never,
    destroy: () => undefined,
  });
  const store = storeBase as HandleStore;
  const handle: FakeHandle = {
    epicId,
    userId: null,
    hostId: "test-host",
    // A production handle has no `doc` / `awareness`: the replica lives on the
    // worker thread and a `Y.Doc` cannot cross a structured clone.
    projection: {
      accept: () => null,
      apply: () => {},
      reject: () => {},
    },
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    store,
    dispose: () => undefined,
    detachTransport: () => undefined,
    requestFreshSnapshot: () => undefined,
    wakeTransport: () => undefined,
    isClean: () => !state.isDirty,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ARTIFACT_RECORDS,
    setDirty: (isDirty, queueSize) => {
      state.isDirty = isDirty;
      state.unsyncedQueueSize = queueSize;
      for (const s of subscribers) s();
    },
    discardCalls: 0,
  };
  return handle;
}

interface FreshRequest {
  readonly saveFileEdits?: boolean;
  readonly requestId: string;
  readonly reviewOnly?: boolean;
}

interface FreshReply {
  readonly requestId: string;
  readonly snapshot: ReadonlyArray<unknown>;
}

interface AppLifecycleFake {
  setUnsyncedEditsSnapshot: MockInstance<
    (snapshot: ReadonlyArray<unknown>) => Promise<void>
  >;
  acknowledgeQuitRequest: MockInstance<(requestId: string) => Promise<void>>;
  respondToQuitRequest: MockInstance<
    (decision: QuitDecisionPayload) => Promise<void>
  >;
  onQuitRequested: MockInstance<
    (handler: (request: unknown) => void) => {
      dispose: () => void;
    }
  >;
  onGetFreshUnsyncedSnapshot: MockInstance<
    (handler: (request: FreshRequest) => void) => {
      dispose: () => void;
    }
  >;
  respondFreshUnsyncedSnapshot: MockInstance<
    (reply: FreshReply) => Promise<void>
  >;
  emitQuitRequest: (request: unknown) => void;
  emitFreshQuery: (request: FreshRequest) => void;
}

interface LegacyAppLifecycleFake {
  setUnsyncedEditsSnapshot: MockInstance<
    (snapshot: ReadonlyArray<unknown>) => Promise<void>
  >;
  respondToQuitRequest: MockInstance<
    (decision: QuitDecisionPayload) => Promise<void>
  >;
  onQuitRequested: MockInstance<
    (handler: (request: unknown) => void) => {
      dispose: () => void;
    }
  >;
  emitQuitRequest: (request: unknown) => void;
}

function installAppLifecycleFake(): AppLifecycleFake {
  let emitQuit: ((request: unknown) => void) | null = null;
  let emitFresh: ((request: FreshRequest) => void) | null = null;
  const fake: AppLifecycleFake = {
    setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
    acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
    respondToQuitRequest: vi.fn(() => Promise.resolve()),
    onQuitRequested: vi.fn((handler) => {
      emitQuit = handler;
      return {
        dispose: () => {
          emitQuit = null;
        },
      };
    }),
    onGetFreshUnsyncedSnapshot: vi.fn((handler) => {
      emitFresh = handler;
      return {
        dispose: () => {
          emitFresh = null;
        },
      };
    }),
    respondFreshUnsyncedSnapshot: vi.fn(() => Promise.resolve()),
    emitQuitRequest: (request) => {
      if (emitQuit === null) throw new Error("no quit-request subscriber");
      emitQuit(request);
    },
    emitFreshQuery: (request) => {
      if (emitFresh === null) throw new Error("no fresh-query subscriber");
      emitFresh(request);
    },
  };
  const windowHost = window as WindowMutable;
  windowHost.runnerHost = {
    appLifecycle: {
      setUnsyncedEditsSnapshot: fake.setUnsyncedEditsSnapshot,
      acknowledgeQuitRequest: fake.acknowledgeQuitRequest,
      respondToQuitRequest: fake.respondToQuitRequest,
      onQuitRequested: fake.onQuitRequested,
      onGetFreshUnsyncedSnapshot: fake.onGetFreshUnsyncedSnapshot,
      respondFreshUnsyncedSnapshot: fake.respondFreshUnsyncedSnapshot,
    },
  };
  return fake;
}

function installLegacyAppLifecycleFake(): LegacyAppLifecycleFake {
  let emitQuit: ((request: unknown) => void) | null = null;
  const fake: LegacyAppLifecycleFake = {
    setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
    respondToQuitRequest: vi.fn(() => Promise.resolve()),
    onQuitRequested: vi.fn((handler) => {
      emitQuit = handler;
      return {
        dispose: () => {
          emitQuit = null;
        },
      };
    }),
    emitQuitRequest: (snapshot) => {
      if (emitQuit === null) throw new Error("no quit-request subscriber");
      emitQuit(snapshot);
    },
  };
  const windowHost = window as WindowMutable;
  windowHost.runnerHost = {
    appLifecycle: {
      setUnsyncedEditsSnapshot: fake.setUnsyncedEditsSnapshot,
      respondToQuitRequest: fake.respondToQuitRequest,
      onQuitRequested: fake.onQuitRequested,
    },
  };
  return fake;
}

type WindowMutable = Window & RunnerHostOnWindow;

const TAB_ID = "tab-T";

/** A spec tile `name`, openable in the canvas, under the instance id `inst-<name>`. */
function specTile(name: string) {
  return makeOpenableNodeRef({
    id: `spec-${name}`,
    instanceId: `inst-${name}`,
    type: "spec",
    name,
    hostId: "test-host",
  });
}

function clearRegistry(): void {
  __getOpenEpicRegistryForTests().disposeAll();
}

function clearRunnerHost(): void {
  const windowHost = window as WindowMutable;
  delete windowHost.runnerHost;
}

describe("QuitInterceptBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearRegistry();
    clearRunnerHost();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    clearRegistry();
    clearRunnerHost();
    setActiveDesktopPerWindowProjectionBridge(null);
    setEpicCanvasDesktopProjectionBridge(null);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  it("is a no-op when window.runnerHost.appLifecycle is undefined", () => {
    // No runner host installed - rendering must not throw and must not emit
    // a dialog even if there are unsynced edits in the registry.
    const registry = __getOpenEpicRegistryForTests();
    const handle = buildHandle("e1", "Epic One");
    registry.acquire("e1", () => handle);
    handle.setDirty(true, 3);

    render(<QuitInterceptBridge />);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("pushes the current registry snapshot to main on mount and on changes (debounced)", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    const handleB = buildHandle("eB", "Beta");
    registry.acquire("eA", () => handleA);
    registry.acquire("eB", () => handleB);
    handleA.setDirty(true, 0);

    render(<QuitInterceptBridge />);

    // Debounce window has not elapsed yet.
    expect(fake.setUnsyncedEditsSnapshot).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(1);
    expect(fake.setUnsyncedEditsSnapshot.mock.calls[0][0]).toEqual([
      {
        epicId: "eA",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
    ]);

    // A subsequent change triggers another debounced push.
    act(() => {
      handleB.setDirty(true, 1);
    });
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(2);
    const latest = fake.setUnsyncedEditsSnapshot.mock.calls[1][0];
    expect(latest).toEqual([
      {
        epicId: "eA",
        title: "Alpha",
        queueSize: 0,
        isDirty: true,
        unsyncable: false,
      },
      {
        epicId: "eB",
        title: "Beta",
        queueSize: 1,
        isDirty: true,
        unsyncable: false,
      },
    ]);
  });

  it("renders the quit dialog with the correct copy and epic titles on quitRequested", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    const handleB = buildHandle("eB", "Beta");
    registry.acquire("eA", () => handleA);
    registry.acquire("eB", () => handleB);
    handleA.setDirty(true, 2);
    handleB.setDirty(true, 1);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest([
        { epicId: "eA", title: "Alpha", queueSize: 2 },
        { epicId: "eB", title: "Beta", queueSize: 1 },
      ]);
    });

    // Neither half may promise that syncing is under way or that waiting is
    // the user's only option: a buffer retained across a host re-point has no
    // transport, so it never syncs, and `userCancelled` is a real exit.
    expect(screen.getByText("You have unsynced changes.")).not.toBeNull();
    expect(
      screen.getByText(
        "2 tasks have not finished syncing. Quitting continues on its own if they do, but some never will. Cancel to stay in the app, or quit and discard them.",
      ),
    ).not.toBeNull();

    const list = screen.getByTestId("quit-intercept-epic-list");
    expect(list.textContent).toContain("Alpha");
    expect(list.textContent).toContain("Beta");
  });

  // F: `unsyncable` was declared on `AppLifecycleUnsyncedEditsEntry` but the
  // parser never read it off the wire payload, so it was permanently
  // `undefined` regardless of what main sent. Pins both directions: an
  // explicit `false` must round-trip as `false` (not get coerced to the
  // absent-value default), and an explicit `true` and a genuinely absent
  // field must both come out `true` - the safe reading when durability is
  // unknown, since main's own parser (ipc-parsers.ts) refuses a row missing
  // it outright rather than guessing.
  it("round-trips unsyncable: true, false, and defaults an absent field to true", () => {
    const parsed = __parseQuitSnapshotForTests([
      { epicId: "eA", title: "Alpha", queueSize: 2, unsyncable: true },
      { epicId: "eB", title: "Beta", queueSize: 1, unsyncable: false },
      { epicId: "eC", title: "Gamma", queueSize: 3 },
    ]);
    expect(parsed.map((entry) => [entry.epicId, entry.unsyncable])).toEqual([
      ["eA", true],
      ["eB", false],
      ["eC", true],
    ]);
  });

  it("ranks the acting safe exit above the inert one: Cancel is last and carries the only primary fill", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest([{ epicId: "eA", title: "Alpha", queueSize: 2 }]);
    });

    const footer = screen.getByTestId("quit-intercept-discard").parentElement;
    // Positive premise, thrown rather than asserted: without a real footer
    // every ranking below would run over an empty list and pass by vacancy.
    if (footer === null) throw new Error("the quit dialog footer is missing");
    const buttons = Array.from(footer.querySelectorAll("button"));
    expect(buttons.length).toBe(3);

    // `DialogFooter` is `flex flex-col-reverse … sm:flex-row sm:justify-end`,
    // so at `sm:` and above DOM order paints left to right: the last child is
    // the rightmost control. This dialog family reserves that slot for the safe
    // action (`unsynced-close-dialog`, `unsynced-epic-move-dialog`), and it
    // used to hold "Wait" - which has no `onClick` and, against a retained
    // buffer, can never resolve.
    expect(buttons.map((button) => button.getAttribute("data-testid"))).toEqual(
      [
        "quit-intercept-discard",
        "quit-intercept-wait",
        "quit-intercept-cancel",
      ],
    );

    // Stated as "which controls carry the primary fill", not as "Wait does
    // not", so the assertion reports the real ranking on failure and cannot be
    // satisfied by a footer where nothing is emphasised at all. On the unfixed
    // tree this reads `["quit-intercept-wait"]`.
    const primaryFilled = buttons
      .filter((button) => button.className.split(" ").includes("bg-primary"))
      .map((button) => button.getAttribute("data-testid"));
    expect(primaryFilled).toEqual(["quit-intercept-cancel"]);
  });

  it("acknowledges serviced quit requests and responds with the active request id across retries", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-1",
        snapshot: [{ epicId: "eA", title: "Alpha", queueSize: 2 }],
      });
    });
    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-2",
        snapshot: [{ epicId: "eA", title: "Alpha", queueSize: 2 }],
      });
    });

    expect(fake.acknowledgeQuitRequest).toHaveBeenCalledTimes(2);
    expect(fake.acknowledgeQuitRequest).toHaveBeenNthCalledWith(1, "quit-1");
    expect(fake.acknowledgeQuitRequest).toHaveBeenNthCalledWith(2, "quit-2");

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "quit-2",
      decision: "userConfirmedDiscard",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("Wait keeps the dialog open until every session drains, then auto-responds proceed", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 3);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest([{ epicId: "eA", title: "Alpha", queueSize: 3 }]);
    });

    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(fake.respondToQuitRequest).not.toHaveBeenCalled();

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-wait"));
    });
    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(fake.respondToQuitRequest).not.toHaveBeenCalled();

    // A partial drain must NOT dismiss the dialog.
    act(() => {
      handleA.setDirty(true, 1);
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(fake.respondToQuitRequest).not.toHaveBeenCalled();

    // Once the registry's unsynced map is empty, auto-proceed fires.
    act(() => {
      handleA.setDirty(false, 0);
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith("proceed");
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("Quit and discard drops in-memory edits for every dirty session and responds userConfirmedDiscard", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    const handleB = buildHandle("eB", "Beta");
    registry.acquire("eA", () => handleA);
    registry.acquire("eB", () => handleB);
    handleA.setDirty(true, 4);
    handleB.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest([
        { epicId: "eA", title: "Alpha", queueSize: 4 },
        { epicId: "eB", title: "Beta", queueSize: 2 },
      ]);
    });

    const discardButton = screen.getByTestId("quit-intercept-discard");
    act(() => {
      fireEvent.click(discardButton);
    });

    expect(handleA.discardCalls).toBe(1);
    expect(handleB.discardCalls).toBe(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith(
      "userConfirmedDiscard",
    );
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("Quit and discard still works after clicking Wait first", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    const handleB = buildHandle("eB", "Beta");
    registry.acquire("eA", () => handleA);
    registry.acquire("eB", () => handleB);
    handleA.setDirty(true, 4);
    handleB.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest([
        { epicId: "eA", title: "Alpha", queueSize: 4 },
        { epicId: "eB", title: "Beta", queueSize: 2 },
      ]);
    });

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-wait"));
    });
    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(fake.respondToQuitRequest).not.toHaveBeenCalled();

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    expect(handleA.discardCalls).toBe(1);
    expect(handleB.discardCalls).toBe(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith(
      "userConfirmedDiscard",
    );
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("replies to fresh-snapshot queries from the live registry and cancels the ambient debounce", async () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    const handleB = buildHandle("eB", "Beta");
    registry.acquire("eA", () => handleA);
    registry.acquire("eB", () => handleB);
    handleA.setDirty(true, 4);

    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });

    render(<QuitInterceptBridge />);

    // A fresh query arrives before the ambient debounce fires.
    act(() => {
      fake.emitFreshQuery({ requestId: "req-42" });
    });
    const reply = await replied.promise;

    expect(fake.respondFreshUnsyncedSnapshot).toHaveBeenCalledTimes(1);
    expect(reply.requestId).toBe("req-42");
    expect(reply.snapshot).toEqual([
      {
        epicId: "eA",
        title: "Alpha",
        queueSize: 4,
        isDirty: true,
        unsyncable: false,
      },
    ]);

    // The in-flight ambient debounce was cancelled - advancing past the
    // debounce window MUST NOT fire a `setUnsyncedEditsSnapshot` push.
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(fake.setUnsyncedEditsSnapshot).not.toHaveBeenCalled();
  });

  it("defers the fresh-snapshot reply until the per-window projection flush has landed in main", async () => {
    // The quit intercept must not answer main until the debounced per-window
    // projection (tabs/canvas/drafts) has been flushed to main, so main's
    // subsequent `desktopStateStore.flush()` persists the latest layout.
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 4);

    const flushStarted = Promise.withResolvers<void>();
    const flushGate = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });
    const flushBridge: DesktopPerWindowProjectionBridge = {
      update: () => Promise.resolve(),
      flush: () => {
        flushStarted.resolve();
        return flushGate.promise;
      },
      dispose: () => undefined,
    };
    setActiveDesktopPerWindowProjectionBridge(flushBridge);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitFreshQuery({ requestId: "req-flush" });
    });
    await flushStarted.promise;

    // Flush still pending -> the reply must NOT have gone out yet.
    expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();

    flushGate.resolve();
    const reply = await replied.promise;

    expect(fake.respondFreshUnsyncedSnapshot).toHaveBeenCalledTimes(1);
    expect(reply.requestId).toBe("req-flush");
  });

  it("includes the later canvas edit sent while a fresh quit reply waits for desktop", async () => {
    const fake = installAppLifecycleFake();
    // Only the unrelated write is held; every IPC after it is acknowledged at
    // once, so the order of writes and the moment of the reply are decided by
    // the test's own signals.
    const releaseUnrelated = Promise.withResolvers<void>();
    const unrelatedStarted = Promise.withResolvers<void>();
    const acknowledged: Array<DesktopPerWindowStatePatch> = [];
    const bridge = createDesktopPerWindowProjectionBridge({
      update: async (patch) => {
        if (patch.activeTabId === "unrelated") {
          unrelatedStarted.resolve();
          await releaseUnrelated.promise;
        }
        acknowledged.push(patch);
        return { revision: acknowledged.length };
      },
    });
    setActiveDesktopPerWindowProjectionBridge(bridge);
    // The canvas store is the real producer of every canvas write below.
    setEpicCanvasDesktopProjectionBridge(bridge);
    // What the desktop had acknowledged at the moment the reply went out.
    const replied = Promise.withResolvers<{
      readonly acknowledgedAtReply: ReadonlyArray<DesktopPerWindowStatePatch>;
    }>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation(() => {
      replied.resolve({ acknowledgedAtReply: [...acknowledged] });
      return Promise.resolve();
    });
    render(<QuitInterceptBridge />);

    // The unrelated acknowledgement keeps the fresh reply in flight.
    void bridge.update({ activeTabId: "unrelated" });
    void bridge.flush();
    await unrelatedStarted.promise;

    // T = [A, C] comes from genuine canvas writes, then the quit request
    // asks for a fresh snapshot and flushes [A, C] while the unrelated write
    // is still in flight.
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, "epic-T", "T");
    store.openTileInTab(TAB_ID, specTile("A"));
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, specTile("C"));
    act(() => {
      fake.emitFreshQuery({ requestId: "req-quit-barrier" });
    });
    expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();

    // Only now does a later local edit of the same tab land: D.
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, specTile("D"));
    releaseUnrelated.resolve();

    const { acknowledgedAtReply } = await replied.promise;
    expect(fake.respondFreshUnsyncedSnapshot.mock.calls[0][0].requestId).toBe(
      "req-quit-barrier",
    );
    const tilesAtReply = acknowledgedAtReply.flatMap((patch) => {
      const canvas = patch.canvasByTabId?.[TAB_ID];
      return canvas === undefined ? [] : [canvas];
    });
    expect(
      tilesAtReply.map((canvas) =>
        Object.keys(
          parseEpicCanvasState(canvas)?.tilesByInstanceId ?? {},
        ).sort(),
      ),
    ).toEqual([
      ["inst-A", "inst-C"],
      ["inst-A", "inst-C", "inst-D"],
    ]);
  });

  it("still replies with the current unsynced edits when the real projection bridge's write is rejected", async () => {
    const fake = installAppLifecycleFake();
    const handle = buildHandle("eDirty", "Dirty epic");
    __getOpenEpicRegistryForTests().acquire("eDirty", () => handle);
    handle.setDirty(true, 2);
    // The desktop's answer to the write is held: the test decides when it
    // refuses, and announces when the write has reached IPC.
    const refusal = Promise.withResolvers<never>();
    const writeStarted = Promise.withResolvers<void>();
    const bridge = createDesktopPerWindowProjectionBridge({
      update: () => {
        writeStarted.resolve();
        return refusal.promise;
      },
    });
    setActiveDesktopPerWindowProjectionBridge(bridge);
    setEpicCanvasDesktopProjectionBridge(bridge);
    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });
    // The terminal error a rejected flush would reach if the quit handler
    // waited on it with a fail-fast combinator instead of settling it.
    const replyFailed = Promise.withResolvers<void>();
    vi.spyOn(appLogger, "error").mockImplementation((message) => {
      if (message === "[quit-intercept] fresh-snapshot reply failed") {
        replyFailed.resolve();
      }
    });
    render(<QuitInterceptBridge />);

    // A genuine canvas write whose projection the desktop will refuse.
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, "epic-T", "T");
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, specTile("A"));
    act(() => {
      fake.emitFreshQuery({ requestId: "req-rejected-write" });
    });
    await writeStarted.promise;

    try {
      // Let the other quit barriers settle while the projection is held.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();
    } finally {
      refusal.reject(new Error("the desktop refused the write"));
    }

    const first = await Promise.race([
      replied.promise.then(() => "reply" as const),
      replyFailed.promise.then(() => "error-log" as const),
    ]);
    expect(first).toBe("reply");
    const reply = await replied.promise;
    expect(reply.requestId).toBe("req-rejected-write");
    expect(reply.snapshot).toEqual([
      expect.objectContaining({
        epicId: "eDirty",
        title: "Dirty epic",
        queueSize: 2,
        isDirty: true,
      }),
    ]);
  });

  it.each(["close", "quit", "sign out", "switch account"])(
    "only a non-last close saves the current person's active file before replying (%s)",
    async (action) => {
      const fake = installAppLifecycleFake();
      const previous = useAuthStore.getState();
      const userId = "author";
      previous.setSignedIn(
        { userId, userName: "Author", email: "author@example.com" },
        { userId, username: "Author" },
        [],
      );
      vi.spyOn(indexedDbFileEditRecoveryJournal, "load").mockResolvedValue(
        null,
      );
      vi.spyOn(indexedDbFileEditRecoveryJournal, "save").mockResolvedValue(
        undefined,
      );
      vi.spyOn(indexedDbFileEditRecoveryJournal, "remove").mockResolvedValue(
        undefined,
      );
      const writerStarted = Promise.withResolvers<void>();
      const publish = Promise.withResolvers<void>();
      const { runtime } = fileEditRuntimeRegistry.attach({
        identity: {
          userId,
          hostId: "host",
          workspacePath: "/repo",
          filePath: "a",
        },
        surfaceId: "tile",
        initialDisk: { content: "before", revision: "base" },
        writer: async (request) => {
          writerStarted.resolve();
          await publish.promise;
          return {
            workspacePath: request.workspacePath,
            filePath: request.filePath,
            status: "saved",
            revision: "new",
          };
        },
      });
      try {
        await runtime.whenRecovered();
        expect(runtime.claimOwnership("tile")).toBe(true);
        runtime.setDraft("tile", "after");
        if (action === "sign out") useAuthStore.getState().setSignedOut();
        if (action === "switch account")
          useAuthStore.getState().setSignedIn(
            {
              userId: "other",
              userName: "Other",
              email: "other@example.com",
            },
            { userId: "other", username: "Other" },
            [],
          );
        render(<QuitInterceptBridge />);
        const reply = Promise.withResolvers<void>();
        fake.respondFreshUnsyncedSnapshot.mockImplementation(() => {
          reply.resolve();
          return Promise.resolve();
        });
        act(() =>
          fake.emitFreshQuery(
            action === "quit"
              ? { requestId: action }
              : { requestId: action, saveFileEdits: true },
          ),
        );
        const first = await Promise.race([
          writerStarted.promise.then(() => "writer"),
          reply.promise.then(() => "reply"),
        ]);
        if (action !== "close") {
          expect(first).toBe("reply");
          expect(runtime.store.getState()).toMatchObject({
            status: "dirty",
            recoveryStatus: "persisted",
          });
          return;
        }
        expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();
        publish.resolve();
        await reply.promise;
        expect(runtime.store.getState()).toMatchObject({
          status: "clean",
          baselineContent: "after",
          baselineRevision: "new",
        });
      } finally {
        publish.resolve();
        await fileEditRuntimeRegistry.teardown();
        useAuthStore.setState(previous, true);
      }
    },
  );

  it("defers the fresh-snapshot reply until file recovery persistence completes", async () => {
    const fake = installAppLifecycleFake();
    const recoveryStarted = Promise.withResolvers<void>();
    const recoveryGate = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });
    vi.spyOn(fileEditRuntimeRegistry, "flushRecovery").mockImplementation(
      () => {
        recoveryStarted.resolve();
        return recoveryGate.promise;
      },
    );

    render(<QuitInterceptBridge />);
    act(() => {
      fake.emitFreshQuery({ requestId: "req-file-recovery" });
    });
    await recoveryStarted.promise;
    expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();

    recoveryGate.resolve();
    await expect(replied.promise).resolves.toEqual({
      requestId: "req-file-recovery",
      snapshot: [],
    });
  });

  it("still replies to the fresh-snapshot query when the projection flush rejects", async () => {
    // A failed projection write must not make main wait out its fresh-snapshot
    // timeout and fall back to stale state - the reply still goes out.
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 4);
    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });

    const flushBridge: DesktopPerWindowProjectionBridge = {
      update: () => Promise.resolve(),
      flush: () => Promise.reject(new Error("projection flush failed")),
      dispose: () => undefined,
    };
    setActiveDesktopPerWindowProjectionBridge(flushBridge);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitFreshQuery({ requestId: "req-reject" });
    });
    const reply = await replied.promise;

    expect(fake.respondFreshUnsyncedSnapshot).toHaveBeenCalledTimes(1);
    expect(reply.requestId).toBe("req-reject");
  });

  it("does not leave an unhandled rejection when the fresh-snapshot reply IPC itself rejects", async () => {
    // `respondFreshUnsyncedSnapshot` is an `ipcRenderer.invoke` that can
    // reject (main handler removed / sender gone). The response chain must
    // terminate in a `.catch` rather than surfacing an unhandled rejection.
    const logged = Promise.withResolvers<void>();
    const errorSpy = vi.spyOn(appLogger, "error").mockImplementation(() => {
      logged.resolve();
    });
    const fake = installAppLifecycleFake();
    fake.respondFreshUnsyncedSnapshot.mockImplementation(() =>
      Promise.reject(new Error("ipc channel closed")),
    );
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 4);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitFreshQuery({ requestId: "req-ipc-rejects" });
    });
    await logged.promise;

    expect(errorSpy).toHaveBeenCalledWith(
      "[quit-intercept] fresh-snapshot reply failed",
      { requestId: "req-ipc-rejects" },
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });

  it("preserves quit interception when the desktop bridge has not added fresh-query hooks yet", () => {
    const fake = installLegacyAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eA", "Alpha");
    registry.acquire("eA", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledWith([
      {
        epicId: "eA",
        title: "Alpha",
        queueSize: 2,
        isDirty: true,
        unsyncable: false,
      },
    ]);

    act(() => {
      fake.emitQuitRequest([{ epicId: "eA", title: "Alpha", queueSize: 2 }]);
    });
    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    expect(handleA.discardCalls).toBe(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith(
      "userConfirmedDiscard",
    );
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  // T-userCancelled: prior to the third quit-decision verb, Escape / the close
  // button / an outside click were all swallowed by `onOpenChange` refusing
  // every close - the only working control was "Quit and discard". These
  // fixtures pin the reopened doors: each one now RESPONDS "userCancelled",
  // not just dismisses. A path that dismisses without responding leaves main
  // waiting forever - that is the original hang reintroduced, so these stay
  // as separate `it`s rather than one collapsed assertion.

  /**
   * Builds a dirty buffer retained across a host re-point (F10): acquire a
   * dirty live handle, mark it dirty, then `replaceMounted` it with a clean
   * one. The registry retains the outgoing dirty handle because
   * `detachTransport()` has already been called on it - it can never sync,
   * so its row never clears on its own. Verifies the retention actually
   * happened before returning: a fixture built on a retention that silently
   * did not occur would prove nothing about what depends on it.
   */
  function buildRetainedDirtyBuffer(
    registry: OpenEpicSessionRegistry,
    epicId: string,
    title: string,
    queueSize: number,
  ): void {
    const dirty = buildHandle(epicId, title);
    registry.acquireMounted(epicId, () => dirty);
    dirty.setDirty(true, queueSize);
    const clean = buildHandle(epicId, title);
    const replaced = registry.replaceMounted(epicId, dirty, clean, {
      hostStamp: "host-a",
      ownerIdentityKey: "key-a",
    });
    if (!replaced) {
      throw new Error("replaceMounted did not accept the outgoing handle");
    }
    // Positive checks on the premise, not just its consequence: the row
    // exists in the aggregated read path AND the retention count says one
    // buffer is actually held.
    expect(registry.retainedCountForTests(epicId)).toBe(1);
    const rows = registry.getUnsyncedEdits();
    expect(rows.some((row) => row.epicId === epicId)).toBe(true);
  }

  it("Cancel responds userCancelled, unmounts the dialog, and releases the pointer-events lock even with a retained buffer that can never sync", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    buildRetainedDirtyBuffer(registry, "eRetained", "Retained Epic", 3);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-cancel-1",
        snapshot: [
          { epicId: "eRetained", title: "Retained Epic", queueSize: 3 },
        ],
      });
    });

    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();
    // Radix locks the page while a modal dialog is open - confirm the locked
    // value first so the post-cancel assertion is checking the opposite of
    // what is actually true while the dialog is up, not a guess.
    expect(document.body.style.pointerEvents).toBe("none");

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-cancel"));
    });

    // (a) a decision was actually sent, and it is the right one.
    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "quit-cancel-1",
      decision: "userCancelled",
    });
    // (b) the modal is gone.
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    // (c) the surface is interactive again - a decision going out and the
    // dialog staying mounted (or the lock staying on) both pass on a broken
    // version that leaves the app covered.
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("does not auto-resolve while a retained, un-syncable buffer keeps the unsynced-edits row non-empty", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    buildRetainedDirtyBuffer(registry, "eStuck", "Stuck Epic", 5);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-stuck-1",
        kind: "quit",
        snapshot: [{ epicId: "eStuck", title: "Stuck Epic", queueSize: 5 }],
      });
    });

    // Generous advance - a retained buffer with a detached transport has no
    // way to ever clear on its own, so nothing here should ever fire.
    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });

    expect(fake.respondToQuitRequest).not.toHaveBeenCalled();
    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();
  });

  it("keeps the app open, and drops the question with the previous person's titles, when a sign-out empties the registry under an open Quit", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handle = buildHandle("eGone", "Previous person's task");
    registry.acquire("eGone", () => handle);
    handle.setDirty(true, 2);
    render(<QuitInterceptBridge />);
    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-signout-1",
        kind: "quit",
        snapshot: [
          { epicId: "eGone", title: "Previous person's task", queueSize: 2 },
        ],
      });
    });
    expect(screen.getByText("Previous person's task")).not.toBeNull();

    act(() => {
      registry.disposeAll();
    });

    // An emptied registry is not the work having synced: nothing proceeds.
    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "quit-signout-1",
      decision: "userCancelled",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    expect(screen.queryByText("Previous person's task")).toBeNull();
  });

  describe("reviewOnly polling, leading-edge unsyncable push, and aggregated quit guards", () => {
    it("reviewOnly: true skips projection/file-recovery flushes and clears its 150ms journal timer on settle", async () => {
      const fake = installAppLifecycleFake();
      const registry = __getOpenEpicRegistryForTests();
      const projectionFlush = vi.fn(() => Promise.resolve());
      const fileRecoveryFlush = vi.spyOn(
        fileEditRuntimeRegistry,
        "flushRecovery",
      );
      setActiveDesktopPerWindowProjectionBridge({
        update: () => Promise.resolve(),
        flush: projectionFlush,
        dispose: () => undefined,
      });

      const journalGate = Promise.withResolvers<void>();
      vi.spyOn(registry, "flushHeldBodyJournal").mockImplementation(
        () => journalGate.promise,
      );
      const replied = Promise.withResolvers<FreshReply>();
      fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
        replied.resolve(reply);
        return Promise.resolve();
      });

      render(<QuitInterceptBridge />);
      // Drain the initial mount debounce timer so only the bounded journal timer is counted.
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(vi.getTimerCount()).toBe(0);

      act(() => {
        fake.emitFreshQuery({ requestId: "req-review", reviewOnly: true });
      });
      expect(vi.getTimerCount()).toBe(1);
      expect(projectionFlush).not.toHaveBeenCalled();
      expect(fileRecoveryFlush).not.toHaveBeenCalled();
      expect(fake.respondFreshUnsyncedSnapshot).not.toHaveBeenCalled();

      journalGate.resolve();
      const reply = await replied.promise;
      expect(reply).toEqual({ requestId: "req-review", snapshot: [] });
      expect(vi.getTimerCount()).toBe(0);
      expect(projectionFlush).not.toHaveBeenCalled();
      expect(fileRecoveryFlush).not.toHaveBeenCalled();
    });

    it("pushes immediately on unsyncable rising edge while keeping ordinary edits debounced", () => {
      const fake = installAppLifecycleFake();
      const registry = __getOpenEpicRegistryForTests();
      const handleA = buildHandle("eA", "Alpha");
      registry.acquireMounted("eA", () => handleA);

      render(<QuitInterceptBridge />);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(1);

      // Clean -> dirty pushes on the leading edge so a frozen window's first
      // edit is already cached in main before the 100ms debounce elapses.
      act(() => {
        handleA.setDirty(true, 1);
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(2);
      expect(fake.setUnsyncedEditsSnapshot.mock.calls[1][0]).toEqual([
        expect.objectContaining({
          epicId: "eA",
          isDirty: true,
          unsyncable: false,
        }),
      ]);

      // Subsequent edits while already dirty stay debounced (no per-key IPC).
      act(() => {
        handleA.setDirty(true, 2);
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(2);

      // Retaining the dirty handle flips unsyncable false -> true: pushes on leading edge.
      act(() => {
        const clean = buildHandle("eA", "Alpha");
        registry.replaceMounted("eA", handleA, clean, {
          hostStamp: "host-a",
          ownerIdentityKey: "key-a",
        });
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(3);
      expect(fake.setUnsyncedEditsSnapshot.mock.calls[2][0]).toEqual([
        expect.objectContaining({ epicId: "eA", unsyncable: true }),
      ]);

      // A second task becoming newly dirty/unsyncable while eA is already
      // unsyncable also pushes immediately so main learns about it at once.
      const handleB = buildHandle("eB", "Beta");
      registry.acquireMounted("eB", () => handleB);
      act(() => {
        handleB.setDirty(true, 1);
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(4);
      expect(fake.setUnsyncedEditsSnapshot.mock.calls[3][0]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ epicId: "eA", unsyncable: true }),
          expect.objectContaining({ epicId: "eB", isDirty: true }),
        ]),
      );
      act(() => {
        const cleanB = buildHandle("eB", "Beta");
        registry.replaceMounted("eB", handleB, cleanB, {
          hostStamp: "host-b",
          ownerIdentityKey: "key-b",
        });
      });
      expect(fake.setUnsyncedEditsSnapshot).toHaveBeenCalledTimes(5);
      expect(fake.setUnsyncedEditsSnapshot.mock.calls[4][0]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ epicId: "eA", unsyncable: true }),
          expect.objectContaining({ epicId: "eB", unsyncable: true }),
        ]),
      );
    });

    it("aggregated: true blocks local auto-proceed when local edits clear, while snapshot: [] still proceeds and sign-out still cancels", () => {
      const fake = installAppLifecycleFake();
      const registry = __getOpenEpicRegistryForTests();
      const handleA = buildHandle("eA", "Alpha");
      registry.acquire("eA", () => handleA);
      handleA.setDirty(true, 2);

      render(<QuitInterceptBridge />);

      // Empty snapshot still auto-proceeds even when aggregated: true.
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-empty",
          kind: "quit",
          aggregated: true,
          snapshot: [],
        });
      });
      expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
        requestId: "agg-empty",
        decision: "proceed",
      });

      // Aggregated quit stays open even after this window's own handle clears.
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-open",
          kind: "quit",
          aggregated: true,
          snapshot: [
            { epicId: "eA", title: "Alpha", queueSize: 2 },
            { epicId: "eRemote", title: "Remote", queueSize: 1 },
          ],
        });
      });
      expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();

      act(() => {
        handleA.setDirty(false, 0);
      });
      expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();

      // Main refreshing the same requestId updates the displayed task list in
      // place without re-acknowledging or resetting the sign-out generation.
      const acksBeforeRefresh = fake.acknowledgeQuitRequest.mock.calls.length;
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-open",
          kind: "quit",
          aggregated: true,
          refresh: true,
          snapshotRevision: 1,
          snapshot: [{ epicId: "eRemote", title: "Remote", queueSize: 1 }],
        });
      });
      expect(fake.acknowledgeQuitRequest).toHaveBeenCalledTimes(
        acksBeforeRefresh,
      );
      expect(screen.getByText("Remote")).not.toBeNull();
      expect(screen.queryByText("Alpha")).toBeNull();

      // Sign-out (disposeAll) still cancels unconditionally.
      act(() => {
        registry.disposeAll();
      });
      expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(2);
      expect(fake.respondToQuitRequest).toHaveBeenLastCalledWith({
        requestId: "agg-open",
        decision: "userCancelled",
        snapshotRevision: 1,
      });
      expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();

      // A delayed refresh arriving AFTER sign-out or Cancel must be ignored
      // completely: never re-acknowledged and never reopening stale titles.
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-open",
          kind: "quit",
          aggregated: true,
          refresh: true,
          snapshotRevision: 2,
          snapshot: [
            { epicId: "eRemote", title: "Stale Account", queueSize: 1 },
          ],
        });
      });
      expect(fake.acknowledgeQuitRequest).toHaveBeenCalledTimes(
        acksBeforeRefresh,
      );
      expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
      expect(screen.queryByText("Stale Account")).toBeNull();

      // Same-ID refresh arriving in the same act BEFORE React commits a
      // sign-out must preserve the original disposal generation so sign-out
      // still cancels and never leaves stale titles open.
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-signout-race",
          kind: "quit",
          aggregated: true,
          snapshot: [{ epicId: "eOld", title: "Old Account", queueSize: 1 }],
        });
        registry.disposeAll();
        fake.emitQuitRequest({
          requestId: "agg-signout-race",
          kind: "quit",
          aggregated: true,
          refresh: true,
          snapshotRevision: 1,
          snapshot: [{ epicId: "eOld", title: "Old Account", queueSize: 1 }],
        });
      });
      expect(fake.respondToQuitRequest).toHaveBeenLastCalledWith({
        requestId: "agg-signout-race",
        decision: "userCancelled",
        snapshotRevision: 1,
      });
      expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
      expect(screen.queryByText("Old Account")).toBeNull();

      // Clicking Discard on the already-rendered X-only button in the same act
      // as an incoming X+Y refresh (before React commits the updated list) must
      // report the RENDERED revision (0, omitted) rather than the uncommitted
      // ref revision (1) so main cancels instead of discarding unseen Y.
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-commit-race",
          kind: "quit",
          aggregated: true,
          snapshot: [{ epicId: "eX", title: "Task X", queueSize: 1 }],
        });
      });
      const discardButton = screen.getByTestId("quit-intercept-discard");
      act(() => {
        fake.emitQuitRequest({
          requestId: "agg-commit-race",
          kind: "quit",
          aggregated: true,
          refresh: true,
          snapshotRevision: 1,
          snapshot: [
            { epicId: "eX", title: "Task X", queueSize: 1 },
            { epicId: "eY", title: "Task Y", queueSize: 1 },
          ],
        });
        fireEvent.click(discardButton);
      });
      expect(fake.respondToQuitRequest).toHaveBeenLastCalledWith({
        requestId: "agg-commit-race",
        decision: "userConfirmedDiscard",
      });
    });
  });

  it("the close (X) button responds userCancelled and unmounts the dialog", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eX", "Alpha");
    registry.acquire("eX", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-x-1",
        snapshot: [{ epicId: "eX", title: "Alpha", queueSize: 2 }],
      });
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "quit-x-1",
      decision: "userCancelled",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("Escape responds userCancelled and unmounts the dialog", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eEsc", "Alpha");
    registry.acquire("eEsc", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-esc-1",
        snapshot: [{ epicId: "eEsc", title: "Alpha", queueSize: 2 }],
      });
    });

    act(() => {
      fireEvent.keyDown(screen.getByTestId("quit-intercept-dialog"), {
        key: "Escape",
        code: "Escape",
      });
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "quit-esc-1",
      decision: "userCancelled",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  // NOT COVERED HERE - COVERED IN A REAL BROWSER: the third dismissal path, an
  // outside/overlay pointer-down, is asserted end to end by
  // `browser-tests/quit-intercept-cancel.spec.ts` (Playwright, real Chrome).
  // There it responds `userCancelled`, unmounts, and the window is measurably
  // interactive again afterwards. Read
  // the rest of this note as "why not in jsdom", not as "untested".
  //
  // It could not be driven in this jsdom/vitest
  // setup, in or out of this file. Confirmed by direct repro against a bare
  // `radix-ui` `Dialog.Root`/`Content` (no app code at all): firing
  // `fireEvent.pointerDown(document.body)` after flushing the real macrotask
  // Radix's `DismissableLayer` defers its listener registration by
  // (`await act(async () => { await new Promise(r => setTimeout(r, 0)); })`)
  // does dispatch `dismissableLayer.pointerDownOutside` in an *isolated*
  // scratch file, but the identical sequence against this repo's actual
  // `<Dialog><DialogContent>` wrapper (still with zero other app code
  // mounted) never fires it - `onOpenChange` is not called. `vi.useFakeTimers()`
  // is not the variable: the failure reproduces with real timers throughout.
  // This repo's own `promotable-modal-frame.test.tsx` documents the same
  // class of gap ("a bare unguarded dialog does NOT dismiss on
  // `fireEvent.pointerDown` in jsdom either") for a different modal, so this
  // is a pre-existing environment limitation, not something introduced by
  // this change. Escape and the close button both route through the exact
  // same `onOpenChange(false)` callback this component wires up (see the
  // `handleCancel` call site in `quit-intercept-bridge.tsx`'s `onOpenChange`),
  // so the two fixtures above exercise all of the app-level wiring an outside
  // click would also exercise; the part this environment cannot drive is
  // Radix's own decision to call `onOpenChange` on that gesture - which is
  // exactly what the browser regression named above does drive.

  it("re-arms quitDecisionResolvedRef/quitRequestIdRef after Cancel, so a later quit request gets a fresh decision", () => {
    const fake = installAppLifecycleFake();
    const registry = __getOpenEpicRegistryForTests();
    const handleA = buildHandle("eRearm", "Alpha");
    registry.acquire("eRearm", () => handleA);
    handleA.setDirty(true, 2);

    render(<QuitInterceptBridge />);

    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-first",
        snapshot: [{ epicId: "eRearm", title: "Alpha", queueSize: 2 }],
      });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-cancel"));
    });
    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(1);
    expect(fake.respondToQuitRequest).toHaveBeenNthCalledWith(1, {
      requestId: "quit-first",
      decision: "userCancelled",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();

    // A brand-new quit request, with a new requestId, arrives later (e.g. a
    // second Cmd+Q).
    act(() => {
      fake.emitQuitRequest({
        requestId: "quit-second",
        snapshot: [{ epicId: "eRearm", title: "Alpha", queueSize: 2 }],
      });
    });
    expect(screen.getByTestId("quit-intercept-dialog")).not.toBeNull();

    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledTimes(2);
    expect(fake.respondToQuitRequest).toHaveBeenNthCalledWith(2, {
      requestId: "quit-second",
      decision: "userConfirmedDiscard",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });
});

describe("quitting while a new task's first message waits for its computer", () => {
  const EPIC_ID = "eO";
  const FIRST = "fix the login bug";

  beforeEach(() => {
    vi.useFakeTimers();
    clearRegistry();
    clearRunnerHost();
    clearOpeningSends();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    clearRegistry();
    clearRunnerHost();
    clearOpeningSends();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    vi.restoreAllMocks();
  });

  function paragraph(text: string): JsonContent {
    return {
      type: "doc",
      content: [
        text === ""
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text }] },
      ],
    };
  }

  /** The opening of a task's held send, in a tab named `tabName`. */
  function opening(sendId: string, epicId: string, tabName: string): string {
    useEpicCanvasStore
      .getState()
      .seedEpic(epicId, { tabId: `tab-${epicId}`, name: tabName }, []);
    recordOpeningSend({
      sendId,
      epicId,
      instanceId: `tile-${sendId}`,
      content: paragraph(FIRST),
      settings: PICKED_SETTINGS,
      createdAt: 1_000,
      typed: null,
      selection: null,
    });
    return pendingSandboxSendChatId(sendId);
  }

  function type(chatId: string, text: string): void {
    act(() => holdOpeningText(chatId, paragraph(text)));
  }

  function row(title: string) {
    return {
      epicId: EPIC_ID,
      title,
      queueSize: 0,
      isDirty: true,
      unsyncable: true,
    };
  }

  /** What main is told when it asks the window for its edits now. */
  async function fresh(fake: AppLifecycleFake): Promise<FreshReply> {
    const replied = Promise.withResolvers<FreshReply>();
    fake.respondFreshUnsyncedSnapshot.mockImplementation((reply) => {
      replied.resolve(reply);
      return Promise.resolve();
    });
    act(() => {
      fake.emitFreshQuery({ requestId: "req-opening" });
    });
    return replied.promise;
  }

  it("pushes the task's row to main as text is typed", () => {
    const fake = installAppLifecycleFake();
    const chatId = opening("send-o", EPIC_ID, "Sandbox task");
    render(<QuitInterceptBridge />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    type(chatId, "and then the tests");
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(fake.setUnsyncedEditsSnapshot.mock.lastCall?.[0]).toEqual([
      row("Sandbox task"),
    ]);
  });

  it("answers a fresh-snapshot request with the row", async () => {
    const fake = installAppLifecycleFake();
    type(opening("send-o", EPIC_ID, "Sandbox task"), "and then the tests");
    render(<QuitInterceptBridge />);

    expect((await fresh(fake)).snapshot).toEqual([row("Sandbox task")]);
  });

  it("names an untitled task by the start of its first message", async () => {
    const fake = installAppLifecycleFake();
    type(opening("send-o", EPIC_ID, ""), "and then the tests");
    render(<QuitInterceptBridge />);

    expect((await fresh(fake)).snapshot).toEqual([row(FIRST)]);
  });

  it.each(["is delivered", "goes to its New bot box"] as const)(
    "holds the quit until the opening %s",
    (end) => {
      const fake = installAppLifecycleFake();
      const chatId = opening("send-o", EPIC_ID, "Sandbox task");
      type(chatId, "and then the tests");
      render(<QuitInterceptBridge />);

      act(() => {
        fake.emitQuitRequest([row("Sandbox task")]);
      });

      expect(fake.respondToQuitRequest).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("quit-intercept-epic-list").textContent,
      ).toContain("Sandbox task");

      act(() => {
        if (end === "is delivered") dropOpeningSend(chatId);
        else
          showOpeningNewBot(chatId, {
            epicId: EPIC_ID,
            tabId: `tab-${EPIC_ID}`,
            placement: null,
            parentId: null,
            hostId: null,
          });
      });

      expect(fake.respondToQuitRequest).toHaveBeenCalledExactlyOnceWith(
        "proceed",
      );
      expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    },
  );

  it("counts the typed text in the task's own row, which can then not sync", async () => {
    const fake = installAppLifecycleFake();
    const handle = buildHandle(EPIC_ID, "Alpha");
    __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => handle);
    handle.setDirty(true, 2);
    type(opening("send-o", EPIC_ID, "Sandbox task"), "and then the tests");
    render(<QuitInterceptBridge />);

    expect((await fresh(fake)).snapshot).toEqual([
      { ...row("Alpha"), queueSize: 2 },
    ]);
  });

  it("asks nothing for an opening with nothing typed or an empty paragraph", async () => {
    const fake = installAppLifecycleFake();
    opening("send-o", EPIC_ID, "Sandbox task");
    type(opening("send-p", "eP", "Other task"), "");
    render(<QuitInterceptBridge />);

    const { snapshot } = await fresh(fake);
    act(() => {
      fake.emitQuitRequest(snapshot);
    });

    expect(fake.respondToQuitRequest).toHaveBeenCalledExactlyOnceWith(
      "proceed",
    );
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
  });

  it("discards on one click of a legacy request, and drains no session for the opening's task", () => {
    const fake = installAppLifecycleFake();
    type(opening("send-o", EPIC_ID, "Sandbox task"), "and then the tests");
    const drain = vi.spyOn(
      __getOpenEpicRegistryForTests(),
      "drainUnsyncedEdits",
    );
    render(<QuitInterceptBridge />);
    act(() => {
      fake.emitQuitRequest([row("Sandbox task")]);
    });

    fireEvent.click(screen.getByTestId("quit-intercept-discard"));

    expect(fake.respondToQuitRequest).toHaveBeenCalledExactlyOnceWith(
      "userConfirmedDiscard",
    );
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();
    expect(drain).not.toHaveBeenCalled();
  });

  it("closes the window on Close anyway while the text is still held", () => {
    const fake = installAppLifecycleFake();
    type(opening("send-o", EPIC_ID, "Sandbox task"), "and then the tests");
    render(<QuitInterceptBridge />);
    act(() => {
      fake.emitQuitRequest({
        requestId: "close-opening",
        kind: "close-window",
        snapshot: [row("Sandbox task")],
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Close anyway" }));

    expect(fake.respondToQuitRequest).toHaveBeenCalledExactlyOnceWith({
      requestId: "close-opening",
      decision: "userConfirmedDiscard",
    });
  });
});
