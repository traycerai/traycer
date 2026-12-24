/**
 * A new task's Send: the create leaves before its task is drawn, and wherever
 * the Send first has to wait, the task is drawn before that wait.
 */
import "fake-indexeddb/auto";
import { act, screen, type RenderResult } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  mountComposer,
  payloadAt,
  editComposerContent,
  prepareComposerContent,
  sharedComposerMocks,
} from "./landing-composer-real-actions-harness";
import {
  openBoundLandingWindow,
  type BoundLandingWindow,
} from "@/components/home/__tests__/bound-landing-window.fixture";
import * as actionsModule from "@/components/home/hooks/use-landing-composer-actions";
import { markOpenedDraftAsNewTask } from "@/components/task-bots/intro-drafts";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import * as landingDraftStoreModule from "@/stores/home/landing-draft-store";
import {
  clearTaskReservations,
  pendingTasks,
  subscribeTaskReservations,
  taskReservationsSnapshot,
  type TaskReservation,
} from "@/stores/home/pending-task";
import { textDocument } from "@/stores/home/__tests__/sending-draft-fixture";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { requestLeaving } from "@traycer-clients/shared/host-transport/request-leaving";

const { host, createEpic } = sharedComposerMocks();

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) =>
      hostId === "host-test"
        ? {
            hostId,
            label: "Test PC",
            kind: "local" as const,
            websocketUrl: "ws://127.0.0.1:4917/rpc",
            version: "0.0.0-mock",
            transportDialability: "dialable" as const,
            owner: { kind: "user" as const, id: "user-a" },
          }
        : null,
  }),
);

let draftId = "send-first-draft-0";
let draftCount = 0;

function press(): void {
  screen.getByRole("button", { name: "Submit landing" }).click();
}

/** The create reaches the test's host: called, with what it carries. */
function nextCreate(answer: Promise<unknown>): Promise<unknown> {
  const reached = Promise.withResolvers<unknown>();
  createEpic.mockImplementation((request) => {
    reached.resolve(request);
    return answer;
  });
  return reached.promise;
}

function shownTask(): TaskReservation {
  const task = taskReservationsSnapshot().get(draftId);
  if (task === undefined) throw new Error("Expected the task to be shown");
  return task;
}

function putDraftInStrip(id: string): void {
  const draftRef: TabRef = { kind: "draft", id };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(draftRef), ref: draftRef }],
    activeItemId: tabItemId(draftRef),
    systemTabs: { history: null, settings: null },
    stripOrder: [draftRef],
  });
}

function payloadString(root: unknown, path: readonly string[]): string {
  const value = payloadAt(root, path);
  if (typeof value !== "string") {
    throw new Error(`Expected string at ${path.join(".")}`);
  }
  return value;
}

function draftText(id: string): string {
  const draft = landingDraftStoreModule.useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === id);
  if (draft === undefined) throw new Error(`Expected draft ${id}`);
  return extractPlainTextFromComposerJSONContent(draft.content);
}

async function setupNewTaskComposer(
  id: string,
  inStrip: boolean,
): Promise<RenderResult> {
  landingDraftStoreModule.useLandingDraftStore
    .getState()
    .createDraftWithId(id, null);
  if (inStrip) putDraftInStrip(id);
  markOpenedDraftAsNewTask(id);
  const view = mountComposer(id, null);
  await prepareComposerContent();
  return view;
}

async function openDesktopNewTaskComposer(
  signal: AbortSignal,
  id: string,
  inStrip: boolean,
): Promise<{
  readonly bound: BoundLandingWindow;
  readonly view: RenderResult;
}> {
  const bound = await openBoundLandingWindow(signal, {
    accountId: "user-a",
    windowId: "w1",
    directory: null,
    bindSends: true,
  });
  const view = await setupNewTaskComposer(id, inStrip);
  act(() => {
    draftRuntimeRegistry.flush(id);
  });
  await landingDraftStoreModule.flushLandingDraftProjection();
  return { bound, view };
}

beforeEach(() => {
  draftId = `send-first-draft-${String(++draftCount)}`;
  useInitialChatHandoffStore.getState().resetForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
  clearTaskReservations();
  pendingTasks.setState(new Map(), true);
  draftRuntimeRegistry.resetForTesting();
  landingDraftStoreModule.setLandingDraftDesktopProjectionBridge(null);
  landingDraftStoreModule.resetLandingDraftsForTests();
  useInitialChatHandoffStore.getState().resetForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
});

describe("a new task's Send from the desktop app", () => {
  it("sends a draft main already holds before it draws the task", async ({
    signal,
  }) => {
    await openDesktopNewTaskComposer(signal, draftId, true);
    const answer = Promise.withResolvers<unknown>();
    const order: string[] = [];
    onTestFinished(
      subscribeTaskReservations(() => {
        if (taskReservationsSnapshot().has(draftId)) order.push("task drawn");
      }),
    );
    const reached = Promise.withResolvers<void>();
    createEpic.mockImplementation(() => {
      order.push("create sent");
      reached.resolve();
      return answer.promise;
    });

    await act(async () => {
      press();
      await reached.promise;
    });

    expect(order[0]).toBe("create sent");
    expect(order).toContain("task drawn");
    const request = createEpic.mock.calls[0]?.[0];
    expect(shownTask().epicId).toBe(payloadString(request, ["epic", "id"]));

    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("draws the task before it waits for main to store the last edit", async ({
    signal,
  }) => {
    await openDesktopNewTaskComposer(signal, draftId, true);
    const stored = Promise.withResolvers<void>();
    const flush = vi
      .spyOn(landingDraftStoreModule, "flushLandingDraftProjection")
      .mockImplementationOnce(() => stored.promise);
    const answer = Promise.withResolvers<unknown>();
    const reached = nextCreate(answer.promise);
    editComposerContent(textDocument("hello again"));

    act(press);

    expect(flush).toHaveBeenCalledTimes(1);
    const { epicId, tabId } = shownTask();
    expect(useEpicCanvasStore.getState().tabsById[tabId]?.epicId).toBe(epicId);
    expect(pendingTasks.getState().has(draftId)).toBe(true);
    expect(createEpic).not.toHaveBeenCalled();

    const request = await act(async () => {
      stored.resolve();
      return reached;
    });
    expect(payloadString(request, ["epic", "id"])).toBe(epicId);
    expect(
      JSON.stringify(payloadAt(request, ["chat", "initialMessage", "content"])),
    ).toContain("hello again");
    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
    expect(createEpic).toHaveBeenCalledTimes(1);
  });

  it("lists a Send that failed before its task was drawn as unsent", async ({
    signal,
  }) => {
    await openDesktopNewTaskComposer(signal, draftId, true);
    host.createLeaves = false;
    let drawn = false;
    onTestFinished(
      subscribeTaskReservations(() => {
        if (taskReservationsSnapshot().has(draftId)) drawn = true;
      }),
    );
    const settled = Promise.withResolvers<void>();
    onTestFinished(
      pendingTasks.subscribe((tasks) => {
        if (tasks.has(draftId)) settled.resolve();
      }),
    );
    createEpic.mockImplementation(() =>
      Promise.reject(new Error("the create never left")),
    );

    await act(async () => {
      press();
      await settled.promise;
    });

    expect(drawn).toBe(false);
    expect(pendingTasks.getState().get(draftId)?.view.getState()).toMatchObject(
      { failed: true },
    );
    expect(draftText(draftId)).toBe("hello");
  });
});

describe("a new task's Send outside the desktop app", () => {
  it("draws the task before it waits for admission", async () => {
    const admission = Promise.withResolvers<void>();
    const useActions = actionsModule.useLandingComposerActions;
    vi.spyOn(actionsModule, "useLandingComposerActions").mockImplementation(
      (target) => {
        const actions = useActions(target);
        return {
          ...actions,
          admitIntroDraft: (...args) =>
            admission.promise.then(() => actions.admitIntroDraft(...args)),
        };
      },
    );
    await setupNewTaskComposer(draftId, false);
    const answer = Promise.withResolvers<unknown>();
    const reached = nextCreate(answer.promise);

    act(press);

    const { epicId } = shownTask();
    expect(createEpic).not.toHaveBeenCalled();
    const request = await act(async () => {
      admission.resolve();
      return reached;
    });
    expect(payloadString(request, ["epic", "id"])).toBe(epicId);
    await act(async () => {
      answer.resolve({ roomInfo: null });
      await answer.promise;
    });
  });

  it("places the task of a draft closed before its create left", async () => {
    const view = await setupNewTaskComposer(draftId, false);
    host.createLeaves = false;
    const answer = Promise.withResolvers<unknown>();
    const reached = nextCreate(answer.promise);
    const request = await act(async () => {
      press();
      return reached;
    });
    const epicId = payloadString(request, ["epic", "id"]);
    act(() => {
      draftRuntimeRegistry.flush(draftId);
      landingDraftStoreModule.useLandingDraftStore
        .getState()
        .closeDraft(draftId);
    });
    view.unmount();
    act(() => {
      requestLeaving(epicId);
    });
    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    expect(Object.keys(useEpicCanvasStore.getState().tabsById)).toHaveLength(0);

    const placed = Promise.withResolvers<void>();
    onTestFinished(
      useEpicCanvasStore.subscribe((canvas) => {
        if (
          canvas.openTabOrder.some(
            (tabId) => canvas.tabsById[tabId]?.epicId === epicId,
          )
        )
          placed.resolve();
      }),
    );
    await act(async () => {
      answer.resolve({ roomInfo: null });
      await placed.promise;
    });
    expect(createEpic).toHaveBeenCalledTimes(1);
  });
});
