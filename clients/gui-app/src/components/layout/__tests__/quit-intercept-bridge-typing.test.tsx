/**
 * The person can type whenever the app is not in the middle of closing a
 * window or quitting for good: while a quit question is on screen, and after
 * they answered Keep open. These cases type into a real Open-Epic session
 * under the real `QuitInterceptBridge`, with the preload's `appLifecycle`
 * faked at its edge, and watch what the person's typing does to the words
 * main is told about.
 *
 * Nothing holds an edit back at either time, so these pass today; they keep a
 * fence meant for the moment between the last answer and the teardown from
 * reaching further.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

type Handler = (payload: unknown) => void;

interface Edge {
  readonly respondToQuitRequest: Mock<(payload: unknown) => Promise<void>>;
  ask(request: unknown): void;
  /** Main's fresh-snapshot query; resolves with the epics the window named. */
  freshQuery(requestId: string): Promise<string[]>;
}

/** The preload's `appLifecycle`, faked at its edge. */
function installEdge(): Edge {
  const handlers: {
    quit: Handler | null;
    fresh: Handler | null;
  } = { quit: null, fresh: null };
  const respondToQuitRequest = vi.fn((_payload: unknown) => Promise.resolve());
  const replies: Array<{ requestId: string; epicIds: string[] }> = [];
  const appLifecycle = {
    setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
    acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
    respondToQuitRequest,
    onQuitRequested: (handler: Handler) => {
      handlers.quit = handler;
      return { dispose: () => undefined };
    },
    onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
    onGetFreshUnsyncedSnapshot: (handler: Handler) => {
      handlers.fresh = handler;
      return { dispose: () => undefined };
    },
    respondFreshUnsyncedSnapshot: vi.fn((reply: unknown) => {
      if (reply === null || typeof reply !== "object") {
        return Promise.resolve();
      }
      const requestId: unknown = Reflect.get(reply, "requestId");
      const snapshot: unknown = Reflect.get(reply, "snapshot");
      if (typeof requestId === "string" && Array.isArray(snapshot)) {
        replies.push({
          requestId,
          epicIds: snapshot.map((row: unknown) =>
            String(
              row !== null && typeof row === "object"
                ? Reflect.get(row, "epicId")
                : "",
            ),
          ),
        });
      }
      return Promise.resolve();
    }),
  };
  Reflect.set(window, "runnerHost", { appLifecycle });
  return {
    respondToQuitRequest,
    ask: (request) => {
      if (handlers.quit === null) throw new Error("no quit-request subscriber");
      handlers.quit(request);
    },
    freshQuery: async (requestId) => {
      if (handlers.fresh === null) throw new Error("no fresh-query subscriber");
      handlers.fresh({ requestId });
      await waitFor(() => {
        expect(replies.some((reply) => reply.requestId === requestId)).toBe(
          true,
        );
      });
      return (
        replies.find((reply) => reply.requestId === requestId)?.epicIds ?? []
      );
    },
  };
}

function openEpic(epicId: string): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId,
        title: `Epic ${epicId}`,
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: driver.factories,
    // The host never answers a write here, so every edit stays unconfirmed:
    // the unsaved work the quit question is about.
    writeCommand: () => new Promise(() => undefined),
  });
  driver.serve(laneTask({ title: `Epic ${epicId}` }));
  __getOpenEpicRegistryForTests().acquireMounted(epicId, () => handle);
  return handle;
}

/**
 * The person types: a title edit, submitted as the task's write command the way
 * the title editors submit it, which the host has not confirmed.
 */
async function type(handle: OpenedStoreForTest, title: string): Promise<void> {
  const submission = handle.store.getState().submitWriteCommand({
    kind: "update-epic-title",
    title,
    updatedAt: 2,
  });
  if (submission === "busy") throw new Error("a title write is already open");
  if ((await submission) === null)
    throw new Error("the title edit was refused");
  await handle.flush();
}

function heldEpicIds(): string[] {
  return __getOpenEpicRegistryForTests()
    .getUnsyncedEdits()
    .map((row) => row.epicId);
}

const ROW = {
  epicId: "epic-words",
  title: "Words no server has confirmed",
  queueSize: 2,
  isDirty: true,
  unsyncable: false,
};

describe("typing while the app asks, and after the person keeps it open", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  // GUARD (passes today): no fence while a question is on screen.
  it("GUARD: an edit typed while the quit question is on screen is admitted, and the window's next answer to main carries it", async () => {
    const edge = installEdge();
    const first = openEpic("epic-words");
    await type(first, "Words");
    const second = openEpic("epic-typed-later");
    render(<QuitInterceptBridge />);
    act(() => {
      edge.ask({ requestId: "req-1", snapshot: [ROW], kind: "quit" });
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();

    await type(second, "Typed with the question on screen");

    expect(heldEpicIds()).toEqual(["epic-words", "epic-typed-later"]);
    expect(await edge.freshQuery("fresh-1")).toEqual([
      "epic-words",
      "epic-typed-later",
    ]);
    // The question still decides, with those words counted: consent returns,
    // and nothing is dropped.
    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-discard"));
    });
    expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "req-1",
      decision: "userConfirmedDiscard",
    });
    expect(heldEpicIds()).toEqual(["epic-words", "epic-typed-later"]);
  });

  // GUARD (passes today): no fence after Keep open.
  it("GUARD: an edit typed after Keep open is admitted, and a later quit question counts it", async () => {
    const edge = installEdge();
    const first = openEpic("epic-words");
    await type(first, "Words");
    const second = openEpic("epic-typed-later");
    render(<QuitInterceptBridge />);
    act(() => {
      edge.ask({ requestId: "req-1", snapshot: [ROW], kind: "quit" });
    });
    act(() => {
      fireEvent.click(screen.getByTestId("quit-intercept-cancel"));
    });
    expect(edge.respondToQuitRequest).toHaveBeenCalledWith({
      requestId: "req-1",
      decision: "userCancelled",
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).toBeNull();

    await type(second, "Typed after Keep open");

    expect(heldEpicIds()).toEqual(["epic-words", "epic-typed-later"]);
    act(() => {
      edge.ask({
        requestId: "req-2",
        snapshot: [ROW, { ...ROW, epicId: "epic-typed-later" }],
        kind: "quit",
      });
    });
    expect(screen.queryByTestId("quit-intercept-dialog")).not.toBeNull();
    expect(
      screen.getByTestId("quit-intercept-epic-list").children,
    ).toHaveLength(2);
  });
});
