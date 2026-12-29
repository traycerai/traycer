/**
 * An old chat in the chat tile, over the real tile and its real list: a chat
 * whose host recorded where its conversation from before bots in tasks ends
 * is drawn classic for that part, so the person can edit an old message and is
 * asked the question an edit with file changes below it raises. A chat that
 * never folds, and one with nothing recorded, draw as a bot made since: its
 * messages are bubbles, which offer no edit and no such question.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setDefaultDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { installAnimationDouble } from "@/components/chat/__tests__/animation-double";
import { ChatSessionHandleContext } from "@/components/courier/chat-history-fact";
import { setNativeKeyboardState } from "@/lib/native-keyboard";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  __getChatSessionRegistryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { TabHostContext } from "../hooks/use-tab-host-id";
import { ChatHistoryIssueNotice } from "../renderers/chat-history-issue-notice";
import { listedCloneComputer } from "../renderers/__tests__/listed-clone-wire-test-support";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  queuedPromptItem,
  QUEUED_CONTENT,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  editMessageAndSend,
  CUT_AT,
  messageMenuTrigger,
  openTile,
  PLAIN,
  publishBot,
  publishChat,
  snapshotWithEdits,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

/** A view choice this device stored for `chatId`, or `null` when it stored none. */
function storedViewChoice(chatId: string): "detailed" | "conversation" | null {
  const raw = localStorage.getItem(persistKey(STORE_KEYS.courierDetailedView));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) return null;
  const state: unknown = Reflect.get(parsed, "state");
  if (typeof state !== "object" || state === null) return null;
  const owns = (field: string): boolean => {
    const ids: unknown = Reflect.get(state, field);
    return (
      typeof ids === "object" && ids !== null && Object.hasOwn(ids, chatId)
    );
  };
  if (owns("detailedChatIds")) return "detailed";
  if (owns("conversationChatIds")) return "conversation";
  return null;
}

describe("an old chat whose host recorded an old conversation", () => {
  it("asks the revert question when an edit of an old message has file changes below it", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    await editMessageAndSend("message-1");
    await settleLegendList();

    expect(
      await screen.findByText("Submit from a previous message?"),
    ).not.toBeNull();
    expect(screen.getByTestId("revert-on-edit-dialog")).not.toBeNull();
    expect(chatHarness.sent.map((frame) => frame.kind)).not.toContain(
      "editUserMessage",
    );
  });

  it("draws its old messages classic, with a menu to edit them", async () => {
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
  });
});

describe("an unchosen old chat whose history folds while it is open", () => {
  it("opens whole with a disabled eye, then enables it when the old history folds", async () => {
    const animations = installAnimationDouble();
    try {
      hostState.turnRunning = true;
      await openTile({ version: 1, state: "unfolded" }, PLAIN);
      await settleLegendList();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByText("Host chat content")).not.toBeNull();
      const eye = screen.getByTestId("courier-detailed-view-toggle");
      expect(eye.getAttribute("aria-disabled")).toBe("true");
      expect(eye.getAttribute("aria-label")).toBe(
        "Send a message to switch to Focused view",
      );
      fireEvent.click(eye);
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();

      publishBot(
        { version: 1, state: "folded", messageId: "message-her", at: CUT_AT },
        3,
      );
      act(() => {
        emitChatSnapshot(chatHarness.callbacks(), "owner", [
          { ...queuedPromptItem("her", QUEUED_CONTENT), createdAt: 9_000 },
        ]);
      });
      await settleLegendList();

      const fold = await screen.findByTestId("old-history-fold");
      expect(fold.textContent).toContain("Earlier conversation");
      expect(screen.queryByText("Host chat content")).toBeNull();
      const enabled = screen.getByTestId("courier-detailed-view-toggle");
      expect(enabled.getAttribute("aria-disabled")).not.toBe("true");
      expect(enabled.getAttribute("aria-label")).toBe("Detailed view");
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
    } finally {
      animations.restore();
    }
  });
});

describe("a chat that is not an old one", () => {
  it("draws as a new bot when its host states new: no menu to edit its messages, and no fold", async () => {
    await openTile({ version: 1, state: "new" }, PLAIN);
    await settleLegendList();

    expect(messageMenuTrigger("message-1")).toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.queryByTestId("revert-on-edit-dialog")).toBeNull();
  });

  it("keeps the full transcript readable with a pending history notice while its host has not settled history", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();
    await screen.findByText("Host chat content");

    expect(messageMenuTrigger("message-1")).not.toBeNull();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(
      screen
        .getByTestId("chat-history-issue-notice")
        .getAttribute("data-state"),
    ).toBe("pending");
    expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();

    const retryButton = screen.getByTestId("chat-history-retry");
    fireEvent.click(retryButton);
    expect(
      chatHarness.sent.some((frame) => frame.kind === "retryHistoryBackfill"),
    ).toBe(false);
    expect(screen.queryByText("Host chat content")).not.toBeNull();
  });

  it("dispatches retryHistoryBackfill on Try again, ignores lower revisions, and settles on chatHistoryChanged while preserving access", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();

    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "pending" },
          revision: 3,
        },
      });
    });

    const retryButton = screen.getByTestId("chat-history-retry");
    expect(retryButton.hasAttribute("disabled")).toBe(false);
    // Access/composer remains intact while history is pending.
    expect(screen.queryByTestId("composer-editor")).not.toBeNull();

    fireEvent.click(retryButton);
    expect(chatHarness.sent).toContainEqual({
      kind: "retryHistoryBackfill",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);

    // A stale lower revision is ignored and keeps pending active.
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "new" },
          revision: 2,
        },
      });
    });
    expect(
      screen
        .getByTestId("chat-history-issue-notice")
        .getAttribute("data-state"),
    ).toBe("pending");

    // Monotonically higher revision settles the history fact and clears the notice.
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: {
          value: { version: 1, state: "new" },
          revision: 4,
        },
      });
    });
    await settleLegendList();

    expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
    expect(messageMenuTrigger("message-1")).toBeNull();
  });

  it("renders unavailable(no-evidence) with Report, full readable transcript, no fold, hidden view switch, and preserved composer access", async () => {
    useDesktopDialogStore.getState().close();
    useDesktopDialogStore.getState().setReportIssueAvailable(true);
    try {
      await openTile(
        { version: 1, state: "unavailable", reason: "no-evidence" },
        PLAIN,
      );
      await settleLegendList();
      await screen.findByText("Host chat content");

      const notice = screen.getByTestId("chat-history-issue-notice");
      expect(notice.getAttribute("data-state")).toBe("unavailable");
      expect(messageMenuTrigger("message-1")).not.toBeNull();
      expect(screen.queryByTestId("old-history-fold")).toBeNull();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      expect(screen.queryByTestId("composer-editor")).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /report/i }));
      expect(useDesktopDialogStore.getState().activeDialog).toBe(
        "report-issue",
      );
      expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject(
        {
          code: "chat-history:no-evidence",
        },
      );
    } finally {
      useDesktopDialogStore.getState().close();
      useDesktopDialogStore.getState().setReportIssueAvailable(false);
    }
  });

  it("renders the older-host notice without Try again when a committed live chat opens on an older host", async () => {
    await openTile(undefined, PLAIN);
    await settleLegendList();
    await screen.findByText("Host chat content");

    const session = __getChatSessionRegistryForTests().peek(
      EPIC_ID,
      CHAT_ARTIFACT.id,
      CHAT_ARTIFACT.hostId,
    );
    if (session === null) throw new Error("expected live chat session");
    act(() => {
      session.store.setState({ historyFactProtocolSupported: false });
    });

    const notice = screen.getByTestId("chat-history-issue-notice");
    expect(notice.getAttribute("data-state")).toBe("older-host");
    expect(notice.textContent).toContain("runs an older Traycer");
    expect(screen.queryByTestId("chat-history-retry")).toBeNull();
  });

  it("skips keyboard and directory subscriptions while healthy, then toggles keyboard visibility and cleans up", () => {
    type ViewportFn = EventListenerOrEventListenerObject | null;
    const viewportListeners = {
      resize: new Set<EventListenerOrEventListenerObject>(),
      scroll: new Set<EventListenerOrEventListenerObject>(),
    };
    const trackViewport = (
      op: "add" | "delete",
      type: string,
      fn: ViewportFn,
    ): void => {
      if (fn !== null && (type === "resize" || type === "scroll")) {
        viewportListeners[type][op](fn);
      }
    };
    const viewport = new (class extends EventTarget {
      height = 800;
      offsetTop = 0;
      scale = 1;
      override addEventListener(type: string, fn: ViewportFn): void {
        trackViewport("add", type, fn);
        super.addEventListener(type, fn);
      }
      override removeEventListener(type: string, fn: ViewportFn): void {
        trackViewport("delete", type, fn);
        super.removeEventListener(type, fn);
      }
    })();
    const overrideProp = (
      target: object,
      key: string,
      value: object | number,
    ) => {
      const prev = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true });
      return () => {
        if (prev === undefined) Reflect.deleteProperty(target, key);
        else Object.defineProperty(target, key, prev);
      };
    };

    const computer = listedCloneComputer(CHAT_ARTIFACT.hostId, "owner-1");
    const baseEntry = computer.directory.findById(CHAT_ARTIFACT.hostId);
    if (baseEntry === null) throw new Error("expected host directory entry");
    let hostLabel = "Initial Mac";
    const directoryListeners = new Set<() => void>();
    const directory = {
      ...computer.directory,
      onChange: (listener: () => void) => {
        directoryListeners.add(listener);
        return { dispose: () => directoryListeners.delete(listener) };
      },
      findById: (id: string) =>
        id === CHAT_ARTIFACT.hostId ? { ...baseEntry, label: hostLabel } : null,
    };
    liveCloneFixture.current = {
      hostId: CHAT_ARTIFACT.hostId,
      spine: computer.spine,
      directory,
    };
    const session = holdChatSession({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
      connectionStatus: "open",
      pendingApprovals: [],
    });
    const listenerCounts = (): readonly [number, number, number] => [
      viewportListeners.resize.size,
      viewportListeners.scroll.size,
      directoryListeners.size,
    ];
    const resizeViewport = (height: number): void => {
      act(() => {
        viewport.height = height;
        viewport.dispatchEvent(new Event("resize"));
      });
    };
    act(() => {
      session.store.setState({
        history: { value: { version: 1, state: "new" }, revision: 1 },
      });
    });
    setNativeKeyboardState({ open: false, transitioning: false });

    const restoreViewport = overrideProp(window, "visualViewport", viewport);
    const restoreHeight = overrideProp(
      document.documentElement,
      "clientHeight",
      800,
    );

    try {
      render(
        <TabHostContext value={CHAT_ARTIFACT.hostId}>
          <ChatSessionHandleContext value={session}>
            <ChatHistoryIssueNotice
              chatId={CHAT_ARTIFACT.id}
              handle={session}
              isLiveSession
              opening={false}
            />
          </ChatSessionHandleContext>
        </TabHostContext>,
      );

      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(listenerCounts()).toEqual([0, 0, 0]);

      act(() => {
        session.store.setState({
          history: { value: { version: 1, state: "pending" }, revision: 2 },
        });
      });
      const pendingNotice = screen.getByTestId("chat-history-issue-notice");
      expect(pendingNotice.getAttribute("data-state")).toBe("pending");
      expect(listenerCounts()).toEqual([1, 1, 1]);
      resizeViewport(450);
      expect(pendingNotice.hidden).toBe(true);
      resizeViewport(800);
      expect(pendingNotice.hidden).toBe(false);

      act(() =>
        session.store.setState({ historyFactProtocolSupported: false }),
      );
      expect(pendingNotice.textContent).toContain(hostLabel);
      act(() => {
        hostLabel = "Renamed Mac";
        for (const listener of directoryListeners) listener();
      });
      expect(pendingNotice.textContent).toContain("Renamed Mac");

      act(() => {
        session.store.setState({
          historyFactProtocolSupported: true,
          history: {
            value: { version: 1, state: "unavailable", reason: "no-evidence" },
            revision: 3,
          },
        });
      });
      const unavailableNotice = screen.getByTestId("chat-history-issue-notice");
      expect(unavailableNotice.getAttribute("data-state")).toBe("unavailable");
      act(() => setNativeKeyboardState({ open: true, transitioning: false }));
      expect(unavailableNotice.hidden).toBe(true);
      act(() => setNativeKeyboardState({ open: false, transitioning: false }));
      expect(unavailableNotice.hidden).toBe(false);

      act(() => {
        session.store.setState({
          history: { value: { version: 1, state: "new" }, revision: 4 },
        });
      });
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(listenerCounts()).toEqual([0, 0, 0]);
    } finally {
      disposeAllChatSessions();
      setNativeKeyboardState({ open: false, transitioning: false });
      restoreViewport();
      restoreHeight();
      computer.spine.dispose();
      liveCloneFixture.current = null;
    }
  });
});

describe("an already readable old chat with no view pick", () => {
  const old = { version: 1, state: "unfolded" } as const;
  const pane = () => screen.getByTestId("chat-messages-scroll");

  function settledSnapshot() {
    const callbacks = chatHarness.callbacks();
    act(() =>
      emitChatSnapshot(
        {
          ...callbacks,
          onSnapshot: (frame) =>
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                history: { value: old, revision: 1 },
              },
            }),
        },
        "owner",
        [],
      ),
    );
  }

  function history(state: "pending" | "unfolded" | "new", revision: number) {
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: { value: { version: 1, state }, revision },
      });
    });
  }

  it.each(["unfolded", "new"] as const)(
    "keeps the same pane without a switch fade when pending settles to %s",
    async (state) => {
      await openTile(undefined, PLAIN);
      await settleLegendList();
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
      expect(
        screen
          .getByTestId("chat-history-issue-notice")
          .getAttribute("data-state"),
      ).toBe("pending");
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      const before = pane();
      expect(before.textContent).toContain("Host chat content");
      snapshotWithEdits(false, []);
      await settleLegendList();
      expect(pane() === before, "repeat full snapshot").toBe(true);

      const animations = installAnimationDouble();
      const fades: Element[] = [];
      Object.defineProperty(Element.prototype, "animate", {
        configurable: true,
        value(
          this: Element,
          frames: Keyframe[],
          options: KeyframeAnimationOptions,
        ) {
          if (
            this.hasAttribute("data-chat-transcript") &&
            options.duration === 150 &&
            frames[0]?.opacity === 0 &&
            frames[1]?.opacity === 1
          )
            fades.push(this);
          return {
            cancel: () => undefined,
            finished: Promise.resolve(),
            playState: "finished",
          };
        },
      });
      try {
        history(state, 1);
        await settleLegendList();
        const after = pane();
        expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
        expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
        expect(
          screen
            .getByTestId("courier-detailed-view-toggle")
            .getAttribute("aria-label"),
        ).toBe(
          state === "unfolded"
            ? "Send a message to switch to Focused view"
            : "Detailed view",
        );
        if (state === "unfolded") {
          expect(after.querySelector("[data-courier-row-box]")).toBeNull();
        }
        expect
          .soft({
            samePane: after === before,
            connected: before.isConnected,
            fadesFromZero: fades.filter((el) => el.contains(after)).length,
          })
          .toEqual({ samePane: true, connected: true, fadesFromZero: 0 });
        history(state, 2);
        await settleLegendList();
        expect(pane() === after, "repeat history at a higher revision").toBe(
          true,
        );
      } finally {
        animations.restore();
      }
    },
  );

  it("keeps the pane with a Detailed default", async () => {
    setDefaultDetailedView(true);
    try {
      await openTile(undefined, PLAIN);
      await settleLegendList();
      const before = pane();
      history("unfolded", 1);
      await settleLegendList();
      expect(pane() === before).toBe(true);
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-label"),
      ).toBe("Leave detailed view");
    } finally {
      act(() => setDefaultDetailedView(false));
    }
  });

  it("keeps a bot that opened settled in the same pane across another full snapshot carrying the same history", async () => {
    await openTile(old, PLAIN);
    history("unfolded", 1);
    await settleLegendList();
    const before = pane();
    settledSnapshot();
    await settleLegendList();
    expect(pane() === before).toBe(true);
    settledSnapshot();
    await settleLegendList();
    expect(pane() === before).toBe(true);
    expect(
      screen
        .getByTestId("courier-detailed-view-toggle")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it.each([undefined, "agent"] as const)(
    "keeps the pane when an old chat initially labelled %s is identified as a bot",
    async (chatKind) => {
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
      PLAIN.render();
      await screen.findByText("Host chat content");
      publishChat({ chatKind }, 3);
      settledSnapshot();
      await settleLegendList();
      const initial = pane();
      settledSnapshot();
      await settleLegendList();
      const before = pane();
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      expect(initial === before, "two settled answers on the same role").toBe(
        true,
      );
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
      publishBot(old, 4);
      await settleLegendList();
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(pane() === before, "same pane on a late change of role").toBe(
        true,
      );
    },
  );
});
