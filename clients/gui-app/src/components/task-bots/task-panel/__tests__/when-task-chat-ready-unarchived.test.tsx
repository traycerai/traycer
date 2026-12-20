import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { attachChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import { createMemoryHistory } from "@tanstack/react-router";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import {
  forgetExplicitNestedFocusIntents,
  markExplicitNestedFocusIntent,
  resetNestedFocusNavigationIntentsForTests,
} from "@/lib/nested-focus-navigation-intent";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { whenTaskChatReady } from "../when-task-chat-ready";

/** The task `openLookupSession` opens. */
const TASK = "epic-lookups";
const UNAVAILABLE = "Couldn't open the chat: it isn't available.";
const BOT: EpicNodeRef = {
  id: "chat-bot",
  instanceId: "inst-bot",
  type: "chat",
  name: "A bot",
  hostId: "host-1",
};

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;
let toastError: MockInstance<typeof toast.error>;

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  host = createLookupHost(13, LOOKUP_VIEWER);
  detach = attachChatLookupTransport(session.store, host.transport);
  __getOpenEpicRegistryForTests().acquire(TASK, () => session);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const tabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
  // The view tab has landed: a layout the task's bot seeds.
  session.store
    .getState()
    .applyChatRecords([lookupRow(BOT.id, { chatKind: "bot" })], null);
  useEpicCanvasStore.getState().openBotsPaneTileInTab(tabId, BOT);
  toastError = vi.spyOn(toast, "error");
});

afterEach(() => {
  toastError.mockRestore();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetNestedFocusNavigationIntentsForTests();
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("waiting for a chat of a task that lists only its unarchived chats", () => {
  it.each([
    ["a chat the host has no row of", allAbsent],
    [
      "an id that names no chat",
      (ids: readonly string[]): LookupReply => ({
        kind: "rows",
        chats: [],
        absent: [],
        notChat: [...ids],
      }),
    ],
    [
      "a read the host refuses",
      (): LookupReply => {
        throw lookupFailure("FORBIDDEN");
      },
    ],
  ] as const)(
    "ends at once and says the chat isn't available once its read found %s, and a row that lands later opens nothing",
    async (_name, answer) => {
      host.answer = answer;
      const open = vi.fn();

      whenTaskChatReady(TASK, "chat-wanted", open, {
        message: "Couldn't open the chat: it took too long to load.",
        retry: vi.fn(),
      });

      await vi.waitFor(() => {
        expect(toastError).toHaveBeenCalledExactlyOnceWith(UNAVAILABLE, {
          id: `task-chat-ready:${TASK}`,
        });
      });
      session.store
        .getState()
        .applyChatRecords(
          [lookupRow("chat-wanted", { chatKind: "bot" })],
          null,
        );
      await vi.waitFor(() => {
        expect(
          Object.hasOwn(session.store.getState().chats.byId, "chat-wanted"),
        ).toBe(true);
      });

      expect(open).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(host.requests).toEqual([["chat-wanted"]]);
    },
  );

  it("waits, once the layout has landed, for the kind of a child read before its parent, and acts once the parent lands", async () => {
    const answers = answerChildBeforeParent();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(host.requests).toEqual([["chat-child"], ["chat-parent"]]);
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });
    expect(open).not.toHaveBeenCalled();

    answers.release();

    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  /** A child read before its parent, whose kind the parent's read then answers. */
  function answerChildBeforeParent(): { readonly release: () => void } {
    const parentGate = Promise.withResolvers<void>();
    host.answer = async (ids): Promise<LookupReply> => {
      if (ids.includes("chat-parent")) {
        await parentGate.promise;
        return {
          kind: "rows",
          chats: ids.map((id) =>
            lookupRow(id, { chatKind: "bot", archived: true, archivedAt: 4 }),
          ),
          absent: [],
          notChat: [],
        };
      }
      return {
        kind: "rows",
        chats: ids.map((id) =>
          lookupRow(id, {
            parentChatId: "chat-parent",
            archived: true,
            archivedAt: 5,
          }),
        ),
        absent: [],
        notChat: [],
      };
    };
    return { release: () => parentGate.resolve() };
  }

  function boundTabId(): string {
    const tabId = useEpicCanvasStore.getState().activeTabId;
    if (tabId === null) throw new Error("the task's tab is not active");
    return tabId;
  }

  it("ends silently, and opens nothing now or after the parent lands, once the person chooses a tile while it waits for the parent", async () => {
    const answers = answerChildBeforeParent();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(host.requests).toEqual([["chat-child"], ["chat-parent"]]);
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });

    markExplicitNestedFocusIntent(TASK, boundTabId());
    answers.release();

    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-parent"),
      ).toBe(true);
    });
    expect(open).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("still acts once the parent lands when the person chose a tile before the wait began", async () => {
    markExplicitNestedFocusIntent(TASK, boundTabId());
    const answers = answerChildBeforeParent();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });
    answers.release();

    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does not end the wait when the tab's earlier pick is forgotten while it waits for the parent, and still acts once the parent lands", async () => {
    markExplicitNestedFocusIntent(TASK, boundTabId());
    const answers = answerChildBeforeParent();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });
    forgetExplicitNestedFocusIntents(TASK, boundTabId());
    answers.release();

    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  /** A real history on two focus requests of the bound tab, standing on the later one. */
  function historyOnTwoRequests() {
    const tabId = boundTabId();
    const history = createMemoryHistory({
      initialEntries: [
        `/epics/${TASK}/${tabId}?focusArtifactId=artifact-earlier&focusedAt=1`,
        `/epics/${TASK}/${tabId}?focusArtifactId=artifact-later&focusedAt=2`,
      ],
      initialIndex: 1,
    });
    onTestFinished(observeNestedFocusTraversals(history));
    return history;
  }

  it("ends the wait silently when Back returns to an earlier focus request of the tab while it waits for the parent, and opens nothing once the parent lands", async () => {
    const answers = answerChildBeforeParent();
    const history = historyOnTwoRequests();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });
    history.back();
    answers.release();

    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-parent"),
      ).toBe(true);
    });
    expect(open).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("does not end the wait when the return it began after is forgotten while it waits for the parent, and still acts once the parent lands", async () => {
    const history = historyOnTwoRequests();
    history.back();
    const answers = answerChildBeforeParent();
    const open = vi.fn();

    whenTaskChatReady(TASK, "chat-child", open, {
      message: "Couldn't open the chat: it took too long to load.",
      retry: vi.fn(),
    });
    await vi.waitFor(() => {
      expect(
        Object.hasOwn(session.store.getState().chats.byId, "chat-child"),
      ).toBe(true);
    });
    forgetExplicitNestedFocusIntents(TASK, boundTabId());
    answers.release();

    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1);
    });
    expect(toastError).not.toHaveBeenCalled();
  });
});
