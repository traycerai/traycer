import {
  holdChatNotificationPresence,
  readFocusedHostNotificationPresence,
} from "@/lib/notifications/notification-presence";
import { keepReturningBox } from "@/lib/composer/returning-box";
import { setHostedSignIn } from "@/lib/auth/hosted-flag";
import { setWebApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { MergedFallback, SavedPane } from "../first-canvas-fallback";
import {
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { usePaneActivationOwnership } from "../pane-activation";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";
import { useLayoutEffect } from "react";
import { onTestFinished, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  FirstChatPane,
  FirstChatScope,
  FirstChatSurface,
  ChatRecovery,
  CalmChatWait,
} from "../first-chat-wait";
import { useFirstChatPending, useFirstChatHidden } from "../first-chat-pending";

afterEach(cleanup);
function Panel() {
  const pending = useFirstChatPending("task", "tab");
  const hidden = useFirstChatHidden("a");
  return (
    <span>
      {pending ? "pending" : "ready"} {hidden ? "hidden" : "shown"}
    </span>
  );
}
const chat = {
  type: "chat" as const,
  instanceId: "a",
  id: "chat",
  hostId: "host",
  name: "chat",
};
function ui(a: boolean, b: boolean, focused: boolean) {
  return (
    <>
      <Panel />
      <FirstChatScope epicId="task" tabId="tab" enabled>
        <FirstChatPane tile={chat} paneId="p" engaged={focused} />
        <FirstChatPane
          tile={{ ...chat, instanceId: "b" }}
          paneId="q"
          engaged={!focused}
        />
      </FirstChatScope>
      <FirstChatSurface instanceId="a">
        {a ? <CalmChatWait /> : "message"}
      </FirstChatSurface>
      <FirstChatSurface instanceId="b">
        {b ? <CalmChatWait /> : "message"}
      </FirstChatSurface>
    </>
  );
}
it("keeps the covered chat out of notification presence even when a history hold ends", () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const store = useEpicCanvasStore;
  const previous = store.getState();
  onTestFinished(() => {
    focus.mockRestore();
    store.setState(previous, true);
  });
  const tab = store.getState().openEpicTab("task", "Task");
  store.getState().openTileInTab(tab, chat);
  const presence = () => readFocusedHostNotificationPresence()?.entity;
  expect(presence()).toEqual({ epicId: "task", chatId: "chat" });
  const view = render(ui(true, false, true));
  expect.soft(presence()).toEqual({ epicId: "task" });
  const releaseHistory = holdChatNotificationPresence(chat.instanceId);
  releaseHistory();
  expect.soft(presence()).toEqual({ epicId: "task" });
  view.rerender(ui(false, false, true));
  expect(presence()).toEqual({ epicId: "task", chatId: "chat" });
});

it("reveals each ready pane with the matching panel and never covers it again", () => {
  const { rerender } = render(ui(true, true, true));
  expect(screen.getByText("pending hidden")).toBeTruthy();
  expect(screen.getAllByText("Loading conversation…")).toHaveLength(2);
  rerender(ui(true, false, false));
  expect(screen.getByText("ready hidden")).toBeTruthy();
  expect(screen.getAllByText("Loading conversation…")).toHaveLength(1);
  rerender(ui(false, true, true));
  expect(screen.getByText("ready shown")).toBeTruthy();
  expect(screen.queryByText("Loading conversation…")).toBeNull();
});
it("keeps a waiting body independent of the strip", () => {
  render(ui(true, false, true));
  expect(screen.queryByRole("button", { name: "Show task tabs" })).toBeNull();
  expect(screen.getByText("pending hidden")).toBeTruthy();
});
it("leaves no pending state on disposal and allows a same-id reopen", () => {
  const view = render(ui(true, true, true));
  view.unmount();
  render(ui(false, false, true));
  expect(screen.getByText("ready shown")).toBeTruthy();
});

it("projects only the engaged pane and ignores late answers after selection changes", () => {
  const { rerender } = render(ui(true, false, true));
  expect(screen.getByText("pending hidden")).toBeTruthy();
  rerender(ui(true, false, false));
  expect(screen.getByText("ready hidden")).toBeTruthy();
  rerender(ui(true, false, true));
  expect(screen.getByText("pending hidden")).toBeTruthy();
  rerender(ui(false, false, true));
  expect(screen.getByText("ready shown")).toBeTruthy();
});

it.each(["replacement", "reparent", "host", "closed", "failure"])(
  "ends the wait for %s and does not reopen it",
  (reason) => {
    function tree(changed: boolean) {
      let tile: typeof chat | null = chat;
      if (changed && reason === "closed") tile = null;
      if (changed && reason === "host") tile = { ...chat, hostId: "elsewhere" };
      if (changed && reason === "replacement") tile = { ...chat, id: "other" };
      return (
        <>
          <Panel />
          <FirstChatScope
            epicId="task"
            tabId="tab"
            enabled={!changed || reason !== "failure"}
          >
            <FirstChatPane
              tile={tile}
              paneId={changed && reason === "reparent" ? "q" : "p"}
              engaged
            />
          </FirstChatScope>
          <FirstChatSurface instanceId="a">
            <CalmChatWait />
          </FirstChatSurface>
        </>
      );
    }
    const view = render(tree(false));
    expect(screen.getByText("pending hidden")).toBeTruthy();
    view.rerender(tree(true));
    expect(screen.getByText("ready shown")).toBeTruthy();
    view.rerender(tree(false));
    expect(screen.getByText("ready shown")).toBeTruthy();
  },
);

it("does not wait when the first pane has no selected chat", () => {
  render(
    <>
      <Panel />
      <FirstChatScope epicId="task" tabId="tab" enabled>
        <FirstChatPane tile={null} paneId="pane" engaged />
      </FirstChatScope>
    </>,
  );
  expect(screen.getByText("ready shown")).toBeTruthy();
});

function routerForTab(tabId: string): KeybindingRouter {
  return {
    getPathname: () => `/epics/task/${tabId}`,
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

it.each(["focus", "pointer"])(
  "activates the covered second pane on %s before Next and Close",
  (gesture) => {
    const store = useEpicCanvasStore;
    store.setState(store.getInitialState(), true);
    resetTabsStoreForTest();
    onTestFinished(() => {
      store.setState(store.getInitialState(), true);
      resetTabsStoreForTest();
    });
    const tabId = store.getState().openEpicTab("task", "Task");
    seedActiveEpicTabInTabsStore(tabId);
    const b = { ...chat, id: "second", instanceId: "b" };
    const c = { ...chat, id: "third", instanceId: "c" };
    const canvas = {
      root: group("split", "horizontal", [
        pane("p", ["a"]),
        pane("q", ["b", "c"]),
      ]),
      activePaneId: "p",
      tilesByInstanceId: { a: chat, b, c },
      sizesByGroupId: {},
    };
    store.setState({ canvasByTabId: { [tabId]: canvas } });
    function Second() {
      const activation = usePaneActivationOwnership({
        active: false,
        activate: () => {
          store.getState().prepareSetActiveTilePaneFocusTarget(tabId, "q");
        },
      });
      return (
        <div
          onFocusCapture={activation.onFocusCapture}
          onPointerDownCapture={activation.onPointerDownCapture}
        >
          <button type="button">B</button>
          <FirstChatPane tile={b} paneId="q" engaged={false} />
        </div>
      );
    }
    render(
      <FirstChatScope epicId="task" tabId={tabId} enabled>
        <Second />
      </FirstChatScope>,
    );
    const button = screen.getByRole("button", { name: "B" });
    if (gesture === "focus") fireEvent.focus(button);
    else fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);
    const read = () => {
      const current = store.getState().canvasByTabId[tabId];
      if (!current) throw new Error("The task lost its canvas");
      return current;
    };
    expect(read().activePaneId).toBe("q");
    const router = routerForTab(tabId);
    expect(dispatchAction("tab.next", router)).toBe(true);
    expect(findPaneById(read().root, "q")?.activeTabId).toBe("c");
    expect(dispatchAction("tab.close", router)).toBe(true);
    expect(findPaneById(read().root, "p")?.tabInstanceIds).toEqual(["a"]);
    expect(findPaneById(read().root, "q")?.tabInstanceIds).toEqual(["b"]);
  },
);

it("releases the record and panel for recovery while the transcript is still measuring", () => {
  function body(recovery: boolean) {
    return (
      <>
        <Panel />
        <FirstChatScope epicId="task" tabId="tab" enabled>
          <FirstChatPane tile={chat} paneId="p" engaged />
        </FirstChatScope>
        <FirstChatSurface instanceId="a">
          <CalmChatWait />
          {recovery ? <ChatRecovery /> : null}
        </FirstChatSurface>
      </>
    );
  }
  const view = render(body(false));
  expect(screen.getByText("pending hidden")).toBeTruthy();
  view.rerender(body(true));
  expect(screen.getByText("ready shown")).toBeTruthy();
  view.rerender(body(false));
  expect(screen.getByText("ready shown")).toBeTruthy();
});

it("remembers an interrupted saved selection across the task answer", () => {
  const other = { ...chat, id: "second", instanceId: "b" };
  function shell(tile: typeof chat, live: boolean) {
    return (
      <>
        <Panel />
        <FirstChatScope epicId="task" tabId="tab" enabled>
          {live ? (
            <FirstChatPane paneId="p" tile={tile} engaged />
          ) : (
            <SavedPane paneId="p" tile={tile} engaged />
          )}
          <FirstChatPane
            paneId="q"
            tile={{ ...other, instanceId: "neighbor" }}
            engaged={false}
          />
        </FirstChatScope>
      </>
    );
  }
  const view = render(shell(chat, false));
  expect(screen.getByText("pending shown")).toBeTruthy();
  view.rerender(shell(other, false));
  view.rerender(shell(chat, false));
  view.rerender(shell(chat, true));
  expect(screen.getByText("ready shown")).toBeTruthy();
  expect(screen.getAllByTestId("first-chat-cover")).toHaveLength(1);
});

it("uses the same engaged chat before and after a merged pane replaces an empty selection", () => {
  const canvas = {
    root: group("split", "horizontal", [pane("p", []), pane("q", ["a"])]),
    activePaneId: "p",
    tilesByInstanceId: { a: chat },
    sizesByGroupId: {},
  };
  function shell(live: boolean) {
    return (
      <>
        <Panel />
        <FirstChatScope epicId="task" tabId="tab" enabled>
          {live ? (
            <FirstChatPane paneId="q" tile={chat} engaged />
          ) : (
            <MergedFallback canvas={canvas} />
          )}
        </FirstChatScope>
      </>
    );
  }
  const view = render(shell(false));
  expect(screen.getByText("pending shown")).toBeTruthy();
  view.rerender(shell(true));
  expect(screen.getByText("pending hidden")).toBeTruthy();
});

it("keeps the answer when the saved pane hands over to the live pane", () => {
  function scene(saved: boolean) {
    return (
      <FirstChatScope epicId="task" tabId="tab" enabled>
        <FirstChatPane
          key={saved ? "saved" : "live"}
          tile={chat}
          paneId="p"
          engaged
        />
        <FirstChatSurface instanceId="a">
          {saved ? "message" : <CalmChatWait />}
        </FirstChatSurface>
      </FirstChatScope>
    );
  }
  const view = render(scene(true));
  expect(screen.queryByTestId("first-chat-cover")).toBeNull();
  view.rerender(scene(false));
  expect(screen.queryByTestId("first-chat-cover")).toBeNull();
});

/** A chat whose message box this browser keeps, in the front pane of its task. */
function keepBoxOfOpenChat(): void {
  setWebApp(true);
  setHostedSignIn(true);
  const auth = useAuthStore.getState();
  const canvas = useEpicCanvasStore.getState();
  onTestFinished(() => {
    setWebApp(false);
    setHostedSignIn(false);
    useAuthStore.setState(auth, true);
    useEpicCanvasStore.setState(canvas, true);
  });
  useAuthStore.setState({
    profile: { userId: "me", userName: "Me", email: "me@example.com" },
  });
  keepReturningBox(
    { userId: "me", hostId: chat.hostId, epicId: "task", chatId: chat.id },
    {
      harnessId: "claude",
      model: "opus",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    },
  );
  const tab = canvas.openEpicTab("task", "Task");
  canvas.openTileInTab(tab, chat);
}

it("leaves the pane of a chat whose message box is kept uncovered, and its messages unread", () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => focus.mockRestore());
  keepBoxOfOpenChat();
  const presence = () => readFocusedHostNotificationPresence()?.entity;

  const view = render(ui(true, false, true));

  expect(screen.getByText("pending shown")).toBeTruthy();
  expect(screen.queryByTestId("first-chat-cover")).toBeNull();
  expect(presence()).toEqual({ epicId: "task" });
  view.rerender(ui(false, false, true));
  expect(presence()).toEqual({ epicId: "task", chatId: "chat" });
});

it("has a kept message box's place ready in the commit that swaps the saved pane", () => {
  keepBoxOfOpenChat();
  const places: number[] = [];
  function Scene({ pane }: { readonly pane: string }) {
    useLayoutEffect(() => {
      places.push(screen.queryAllByTestId("tile-surface-slot").length);
    });
    return (
      <FirstChatScope epicId="task" tabId="tab" enabled>
        <SavedPane key={pane} paneId="p" tile={chat} engaged />
      </FirstChatScope>
    );
  }

  const view = render(<Scene pane="before the task" />);
  view.rerender(<Scene pane="in the task" />);

  expect(places).toEqual([1, 1]);
});
