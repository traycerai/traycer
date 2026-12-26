/**
 * Call as the chat tile draws it: the button beside Send, and the call bar in
 * place of the toolbar row. The controller is the driver's side of the voice
 * store, so it is a recording driver here; what it does with a press is
 * `components/layout/voice/__tests__/call-controller*.test.tsx`.
 */
import "./chat-tile-queue-edit-stubs";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  QUEUED_CONTENT,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  setEvictedTilePaneVisible,
  setEvictedTileTabSelected,
} from "./chat-tile-evicted-send-pane-visibility-state";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { HeaderCallControl } from "@/components/layout/voice/header-call-control";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import { captureScreenSnapshot } from "@/components/layout/shell/screen-snapshot";
import { TooltipProvider } from "@/components/ui/tooltip";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { createEpicSessionTestHarness } from "./test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type {
  UseVoiceDictation,
  VoiceDictationState,
} from "@/hooks/composer/use-voice-dictation";

const layout = vi.hoisted(() => ({ phone: false, keyboardUp: false }));

/** The box's recorder: `set` is what a hotkey or a press would change. */
const recorder = vi.hoisted(() => ({
  set: (_state: VoiceDictationState): void => undefined,
}));

vi.mock("@/hooks/composer/use-dictation-availability", () => ({
  useDictationAvailability: () => ({ ready: true, preparing: null }),
}));

vi.mock("@/hooks/composer/use-voice-dictation", async () => {
  const { useState } = await import("react");
  return {
    useVoiceDictation: (): UseVoiceDictation => {
      const [state, setState] = useState<VoiceDictationState>("idle");
      recorder.set = setState;
      const stop = (): void => setState("idle");
      return {
        state,
        sessionOpen: state !== "idle",
        errorMessage: null,
        failureClass: null,
        permissionDenied: false,
        start: () => setState("recording"),
        stop,
        toggle: stop,
        cancel: stop,
        getStream: () => null,
      };
    },
  };
});

// The phone's row reads the theme, which the tile's harness does not provide.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return {
    ...actual,
    useIsMobileViewport: () => layout.phone,
  };
});

vi.mock("@/hooks/ui/use-keyboard-focus-layout", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/ui/use-keyboard-focus-layout")
    >();
  return {
    ...actual,
    useKeyboardFocusLayoutWithin: () => layout.keyboardUp,
  };
});

const BOT_NAME = "CI bot";
const OTHER_BOT_ID = "chat-bot";
const TARGET: CallTarget = {
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
  hostId: CHAT_ARTIFACT.hostId,
};

const start = vi.fn<(target: CallTarget, title: string) => void>();
const end = vi.fn<() => void>();
const setMuted = vi.fn<(muted: boolean) => void>();

const taskRecords = createEpicSessionTestHarness(EPIC_ID);

/** What the tile's chat (`chat-1`) is in its task. */
type TileChat = "bot" | "thread" | "worker";

function seedTask(tileChat: TileChat): void {
  const record = (chatId: string, title: string, parentChatId: string | null) =>
    listedChatRecord({
      chatId,
      title,
      parentChatId,
      ownerUserId: "owner-1",
      originHostId: CHAT_ARTIFACT.hostId,
      docResident: true,
    });
  const otherBot = record(OTHER_BOT_ID, BOT_NAME, null);
  const rows = {
    bot: [record(CHAT_ARTIFACT.id, BOT_NAME, null)],
    thread: [
      otherBot,
      {
        ...record(CHAT_ARTIFACT.id, "Flaky test thread", OTHER_BOT_ID),
        chatKind: "thread" as const,
        threadOf: OTHER_BOT_ID,
      },
    ],
    worker: [
      otherBot,
      {
        ...record(CHAT_ARTIFACT.id, "Worker", OTHER_BOT_ID),
        chatKind: "agent" as const,
      },
    ],
  };
  taskRecords.install(
    { title: "Calls", artifactRecords: [], chats: rows[tileChat] },
    "editor",
  );
}

async function openTile(tileChat: TileChat) {
  seedTask(tileChat);
  const tile = renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
  });
  return tile;
}

/** The control the app's chrome draws, beside whatever tile is mounted. */
async function openChrome(): Promise<void> {
  render(
    <TestRouterProvider>
      <TooltipProvider>
        <span data-testid="chrome" />
        <HeaderCallControl place="header" />
      </TooltipProvider>
    </TestRouterProvider>,
  );
  await screen.findByTestId("chrome");
}

function headerControl(): HTMLElement | null {
  return screen.queryByTestId("header-call-control");
}

function voice() {
  return useVoiceSessionStore.getState();
}

/** The controller's write for a press: a call dialing from this chat. */
function dial(target: CallTarget): void {
  act(() => {
    voice().sessionConnecting(target, BOT_NAME);
  });
}

/** The same call, connected. */
function connect(): void {
  act(() => {
    useVoiceSessionStore.setState({ phase: "live" });
  });
}

function callButton(): HTMLElement | null {
  return screen.queryByTestId("composer-call");
}

/** The toolbar's items by test id: everything when idle, only Send in a call. */
function toolbarItems(): ReadonlyArray<string> {
  return [...document.querySelectorAll('[data-testid^="toolbar-item-"]')].map(
    (item) => item.getAttribute("data-testid") ?? "",
  );
}

function barState(): string {
  return screen.getByTestId("composer-call-state").textContent;
}

/** The chat's connection drops, and the one that replaces it opens. */
function reconnectChat(): void {
  const callbacks = chatHarness.callbacks();
  callbacks.onConnectionStatus("reconnecting", null, null, null);
  callbacks.onConnectionStatus("open", null, null, null);
  emitChatSnapshot(callbacks, "owner", []);
}

function ComposerRows(): ReactNode {
  const snapshot = useLayoutSnapshot();
  return (
    <LayoutFormHostContext value="inspector">
      <SurfaceSection
        surface="composer"
        snapshot={snapshot}
        openRows={[]}
        onToggleRow={() => {}}
        onSelectRow={null}
        selectedRow={null}
      />
    </LayoutFormHostContext>
  );
}

/** The layout editor's Composer rows, in a session, beside the mounted tile. */
function openEditor(): void {
  act(() => {
    useLayoutEditorStore.getState().beginSession({
      entry: "keyboard",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
  });
  render(
    <TooltipProvider>
      <ComposerRows />
    </TooltipProvider>,
  );
}

function pressCallDisplay(label: "Shown" | "Hidden"): void {
  const control = screen.getByRole("radiogroup", { name: "Call display" });
  fireEvent.click(within(control).getByRole("radio", { name: label }));
}

/** The button the person reaches just before Send. */
function buttonBeforeSend(): HTMLElement | undefined {
  const buttons = screen.getAllByRole("button");
  return buttons[
    buttons.indexOf(screen.getByRole("button", { name: "Send" })) - 1
  ];
}

beforeEach(() => {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  resetQueueEditTileTest();
  hostState.spokenSendSupported = true;
  hostState.turnRunning = false;
  layout.phone = false;
  layout.keyboardUp = false;
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  useVoiceSessionStore.setState({
    availability: "live",
    driver: { start, end, setMuted },
  });
});

afterEach(() => {
  act(() => useLayoutEditorStore.getState().endSession());
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  cleanUpQueueEditTileTest();
  taskRecords.teardown();
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  start.mockReset();
  end.mockReset();
  setMuted.mockReset();
});

describe("Call beside Send", () => {
  it.each(["bot", "thread"] as const)(
    "is drawn in a %s's chat, named for the bot",
    async (tileChat) => {
      await openTile(tileChat);

      const call = await screen.findByRole("button", {
        name: `Call ${BOT_NAME}`,
      });
      expect(toolbarItems().slice(-2)).toEqual([
        "toolbar-item-call",
        "toolbar-item-send",
      ]);

      fireEvent.focus(call);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        `Call ${BOT_NAME}. Costs credits while on.`,
      );
    },
  );

  it("is not drawn in a worker's chat", async () => {
    await openTile("worker");

    expect(callButton()).toBeNull();
  });

  it.each([
    [
      "the person only views the chat",
      () => emitChatSnapshot(chatHarness.callbacks(), "viewer", []),
    ],
    [
      "the connection is down",
      () =>
        chatHarness
          .callbacks()
          .onConnectionStatus("reconnecting", null, null, null),
    ],
    [
      "the server has not said whether it offers voice",
      () => useVoiceSessionStore.setState({ availability: "unknown" }),
    ],
    [
      "the server offers no voice",
      () => useVoiceSessionStore.setState({ availability: "dormant" }),
    ],
    [
      "the window has no call driver",
      () => useVoiceSessionStore.setState({ driver: null }),
    ],
    [
      "the chat's own connection takes no message marked spoken",
      () => {
        hostState.spokenSendSupported = false;
        reconnectChat();
      },
    ],
  ])("goes while %s", async (_name, take) => {
    await openTile("bot");
    await waitFor(() => expect(callButton()).not.toBeNull());

    act(take);

    expect(callButton()).toBeNull();
  });

  it.each([
    { layoutName: "a desktop", phone: false },
    { layoutName: "a phone", phone: true },
  ])(
    "leaves a bot's box on $layoutName when the editor hides it, and returns directly before Send",
    async ({ phone }) => {
      layout.phone = phone;
      await openTile("bot");
      await waitFor(() => expect(callButton()).not.toBeNull());
      openEditor();

      pressCallDisplay("Hidden");
      expect(callButton()).toBeNull();

      pressCallDisplay("Shown");
      expect(callButton()).not.toBeNull();
      expect(buttonBeforeSend()).toBe(callButton());
      // The phone's row is in a fixed order and wraps no item.
      expect(toolbarItems().slice(-2)).toEqual(
        phone ? [] : ["toolbar-item-call", "toolbar-item-send"],
      );
    },
  );

  it("calls this chat by the bot's name", async () => {
    await openTile("bot");

    fireEvent.click(await screen.findByTestId("composer-call"));

    expect(start).toHaveBeenCalledExactlyOnceWith(TARGET, BOT_NAME);
  });
});

describe("The call bar", () => {
  it("takes the toolbar row's place, keeps the box and Send, and gives the row back at End", async () => {
    await openTile("bot");
    const idleItems = toolbarItems();
    expect(idleItems.length).toBeGreaterThan(1);
    end.mockImplementation(() => voice().sessionEnded(null));

    dial(TARGET);
    connect();

    expect(toolbarItems()).toEqual(["toolbar-item-send"]);
    expect(callButton()).toBeNull();
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id },
          QUEUED_CONTENT,
          null,
        );
    });
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(chatHarness.sent.map((frame) => frame.kind)).toContain("send");
    });

    fireEvent.click(screen.getByTestId("composer-call-end"));

    expect(end).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(toolbarItems()).toEqual(idleItems);
  });

  it("stays on the row for a running call while Call is hidden, then says how it went", async () => {
    await openTile("bot");
    end.mockImplementation(() => voice().sessionEnded("credits"));
    dial(TARGET);
    connect();

    openEditor();
    pressCallDisplay("Hidden");
    expect(screen.getByTestId("composer-call-bar")).not.toBeNull();
    fireEvent.click(screen.getByTestId("composer-call-end"));

    expect(end).toHaveBeenCalledOnce();
    expect(screen.getByTestId("voice-outcome")).not.toBeNull();
    fireEvent.click(screen.getByTestId("voice-outcome-dismiss"));
    expect(callButton()).toBeNull();
  });

  it("says it is calling, then listening, then muted", async () => {
    await openTile("bot");
    setMuted.mockImplementation((muted) => voice().setMuted(muted));

    dial(TARGET);

    const mute = screen.getByRole("button", { name: "Mute" });
    expect(barState()).toBe("Calling…");
    expect(mute.getAttribute("disabled")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Call" }).textContent).toContain(
      BOT_NAME,
    );

    connect();
    expect(barState()).toBe("Listening");

    fireEvent.click(mute);
    expect(setMuted).toHaveBeenLastCalledWith(true);
    expect(barState()).toBe("Muted");

    fireEvent.click(mute);
    expect(setMuted).toHaveBeenLastCalledWith(false);
    expect(barState()).toBe("Listening");
  });

  it("draws captions under both speakers' names only while they are on", async () => {
    await openTile("bot");
    dial(TARGET);
    connect();
    const lines = () => screen.queryByTestId("composer-call-caption-lines");
    expect(lines()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Captions" }));
    act(() => {
      voice().pushCaptionLine({ direction: "input", text: "Is it green?" });
      voice().pushCaptionLine({ direction: "output", text: "It is." });
    });

    const captions = screen.getByRole("list", { name: "Captions" });
    expect(
      within(captions)
        .getAllByRole("listitem")
        .map((line) => [...line.children].map((part) => part.textContent)),
    ).toEqual([
      ["You:", "Is it green?"],
      [`${BOT_NAME}:`, "It is."],
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Captions" }));
    expect(lines()).toBeNull();
  });

  it.each<[string, () => void]>([
    ["why the call ended", () => voice().sessionEnded("credits")],
    ["why the call never began", () => voice().sessionRefused("unavailable")],
  ])("leaves the line saying %s until it is dismissed", async (_name, over) => {
    await openTile("bot");
    const idleItems = toolbarItems();
    dial(TARGET);

    act(over);

    expect(screen.getByTestId("voice-outcome")).not.toBeNull();
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(toolbarItems()).toEqual(["toolbar-item-send"]);

    fireEvent.click(screen.getByTestId("voice-outcome-dismiss"));

    expect(screen.queryByTestId("voice-outcome")).toBeNull();
    expect(toolbarItems()).toEqual(idleItems);
  });

  it("gives the line's place to a recording's controls, and takes it back after", async () => {
    await openTile("bot");
    dial(TARGET);
    act(() => voice().sessionEnded("credits"));
    expect(screen.getByTestId("voice-outcome")).not.toBeNull();

    act(() => recorder.set("recording"));

    expect(screen.queryByTestId("voice-outcome")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Cancel voice input" }),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Stop and insert transcript" }),
    );

    expect(screen.getByTestId("voice-outcome-dismiss")).not.toBeNull();
  });

  it("places speech as Enter in the box does, following the view while the call runs", async () => {
    await openTile("bot");
    dial(TARGET);
    connect();
    expect(voice().steersByDefault).toBe(true);

    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, true));
    expect(voice().steersByDefault).toBe(false);
    act(() => setCourierDetailedView(CHAT_ARTIFACT.id, false));

    expect(voice().steersByDefault).toBe(true);
  });

  it("leaves this chat's row alone while a call placed from another chat runs", async () => {
    await openTile("bot");
    const idleItems = toolbarItems();

    dial({ ...TARGET, chatId: OTHER_BOT_ID });

    expect(voice().phase).toBe("connecting");
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(toolbarItems()).toEqual(idleItems);
  });
});

describe("The call on a phone", () => {
  beforeEach(() => {
    layout.phone = true;
  });

  it("draws Call beside Send and the same bar in the phone's row", async () => {
    await openTile("bot");
    expect(screen.queryByTestId("toolbar-item-send")).toBeNull();
    fireEvent.click(await screen.findByTestId("composer-call"));
    expect(start).toHaveBeenCalledExactlyOnceWith(TARGET, BOT_NAME);

    dial(TARGET);
    connect();

    expect(screen.getByTestId("composer-call-bar")).not.toBeNull();
    expect(barState()).toBe("Listening");
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(callButton()).toBeNull();
  });

  it.each([
    { keyboard: "up", keyboardUp: true, lines: 0 },
    { keyboard: "down", keyboardUp: false, lines: 1 },
  ])(
    "draws $lines outcome lines after a call with the keyboard $keyboard",
    async ({ keyboardUp, lines }) => {
      layout.keyboardUp = keyboardUp;
      await openTile("bot");
      dial(TARGET);

      act(() => voice().sessionEnded("credits"));

      expect(screen.queryAllByTestId("voice-outcome")).toHaveLength(lines);
      expect(screen.queryAllByTestId("voice-outcome-dismiss")).toHaveLength(
        lines,
      );
      expect(screen.queryByRole("button", { name: "End" })).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    },
  );

  it("shows only End and Send beside the field while the keyboard is up", async () => {
    layout.keyboardUp = true;
    await openTile("bot");
    expect(callButton()).toBeNull();

    dial(TARGET);
    connect();

    expect(screen.getByRole("button", { name: "End" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  });
});

/** Every chat tile the window holds, with the task of its tab. */
function openedChats() {
  const { canvasByTabId, tabsById } = useEpicCanvasStore.getState();
  return Object.entries(canvasByTabId).flatMap(([tabId, canvas]) =>
    Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((tile) =>
      tile?.type === "chat"
        ? [
            {
              epicId: tabsById[tabId]?.epicId,
              chatId: tile.id,
              hostId: tile.hostId,
            },
          ]
        : [],
    ),
  );
}

/** The chat tile that holds the focus, and where it sits. */
function focusedChat() {
  const { activeTabId, canvasByTabId } = useEpicCanvasStore.getState();
  if (activeTabId === null) return null;
  const canvas = canvasByTabId[activeTabId];
  if (canvas === undefined || canvas.root === null) return null;
  if (canvas.activePaneId === null) return null;
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  if (pane === null || pane.activeTabId === null) return null;
  const tile = canvas.tilesByInstanceId[pane.activeTabId];
  if (tile?.type !== "chat") return null;
  return {
    chatId: tile.id,
    tabId: activeTabId,
    paneId: pane.id,
    instanceId: pane.activeTabId,
  };
}

describe("A swipe's picture of the screen, taken during a call", () => {
  const CALLER = "Zed on the line";
  const HEARD = "the launch is on friday";
  const SPOKEN = "noted for friday";

  /** The text of the frozen copy, which still holds the rest of the screen. */
  function pictured(): string {
    const snapshot = captureScreenSnapshot(document.body);
    if (snapshot === null) throw new Error("no picture was taken");
    expect(
      snapshot.node.querySelector("[data-composer-editor]"),
    ).not.toBeNull();
    for (const testId of ["composer-call-end", "header-call-end"]) {
      expect(
        snapshot.node.querySelector(`[data-testid="${testId}"]`),
      ).toBeNull();
    }
    return snapshot.node.textContent;
  }

  function dialAndTalk(): void {
    act(() => {
      voice().sessionConnecting(TARGET, CALLER);
      useVoiceSessionStore.setState({ phase: "live" });
      voice().setVoiceNotice({ kind: "may-change" });
      voice().setCaptions(true);
      voice().pushCaptionLine({ direction: "input", text: HEARD });
      voice().pushCaptionLine({ direction: "output", text: SPOKEN });
    });
  }

  function expectNothingOfTheCall(text: string): void {
    for (const part of [
      CALLER,
      "Listening",
      HEARD,
      SPOKEN,
      "may change when reconnecting",
    ]) {
      expect(text).not.toContain(part);
    }
  }

  it("holds nothing of the call, with its box on screen or off it", async () => {
    await openTile("bot");
    await openChrome();
    dialAndTalk();
    for (const part of [CALLER, "Listening", HEARD, SPOKEN, "may change"]) {
      expect(document.body.textContent).toContain(part);
    }

    expectNothingOfTheCall(pictured());

    setEvictedTilePaneVisible(false);
    expect(headerControl()).not.toBeNull();

    expectNothingOfTheCall(pictured());
  });

  it("holds no End from the phone's one-row box", async () => {
    layout.phone = true;
    layout.keyboardUp = true;
    await openTile("bot");
    dialAndTalk();
    expect(screen.getByTestId("composer-call-end")).not.toBeNull();

    expectNothingOfTheCall(pictured());
  });
});

describe("The call in the app's chrome", () => {
  it("is not drawn without a call, or while the tile's bar is on screen", async () => {
    await openTile("bot");
    await openChrome();
    expect(headerControl()).toBeNull();

    dial(TARGET);
    connect();

    expect(screen.getByTestId("composer-call-bar")).not.toBeNull();
    expect(headerControl()).toBeNull();
  });

  it("is drawn once the tile with the bar is gone", async () => {
    const tile = await openTile("bot");
    await openChrome();
    dial(TARGET);
    expect(headerControl()).toBeNull();

    act(() => tile.unmount());

    expect(headerControl()).not.toBeNull();
  });

  it.each([
    ["its pane is hidden", setEvictedTilePaneVisible],
    ["another tab covers it", setEvictedTileTabSelected],
  ])(
    "is drawn while the tile stays mounted but %s",
    async (_name, setOnScreen) => {
      await openTile("bot");
      await openChrome();
      dial(TARGET);

      setOnScreen(false);

      expect(screen.getByTestId("composer-call-bar")).not.toBeNull();
      expect(headerControl()).not.toBeNull();

      setOnScreen(true);

      expect(headerControl()).toBeNull();
    },
  );

  it("is drawn beside the phone's one-row box, which says too little to stand in", async () => {
    layout.phone = true;
    layout.keyboardUp = true;
    await openTile("bot");
    await openChrome();

    dial(TARGET);

    // The box's own End, and no bar around it.
    expect(screen.queryByTestId("composer-call-bar")).toBeNull();
    expect(screen.getByTestId("composer-call-end")).not.toBeNull();
    expect(headerControl()).not.toBeNull();
  });

  it("names the bot and the call's state, mutes through the call once it is live, and ends it", async () => {
    setMuted.mockImplementation((muted) => voice().setMuted(muted));
    end.mockImplementation(() => voice().sessionEnded(null));
    await openChrome();
    dial(TARGET);
    const control = screen.getByRole("region", { name: "Call" });
    const returnSaying = (state: string) =>
      screen.getByRole("button", {
        name: `Return to your call with ${BOT_NAME}, ${state}`,
      });
    const mute = screen.getByTestId("header-call-mute");

    expect(returnSaying("Calling…")).not.toBeNull();
    expect(mute.getAttribute("disabled")).not.toBeNull();

    connect();
    expect(returnSaying("Listening")).not.toBeNull();

    fireEvent.click(mute);
    expect(setMuted).toHaveBeenLastCalledWith(true);
    expect(returnSaying("Muted")).not.toBeNull();

    fireEvent.click(screen.getByTestId("header-call-end"));

    expect(end).toHaveBeenCalledOnce();
    expect(control.isConnected).toBe(false);
  });

  it("returns to the chat the call was placed from, in its task and on its computer", async () => {
    // The route opens tabs only once the window's tab sync is ready.
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await openChrome();
    const placedFrom = {
      epicId: "epic-far",
      chatId: "chat-far",
      hostId: "host-far",
    };
    dial(placedFrom);

    fireEvent.click(screen.getByTestId("header-call-return"));

    await waitFor(() => {
      expect(openedChats()).toContainEqual(placedFrom);
    });
  });

  it("focuses that chat's tile while it is open, and opens it again once closed", async () => {
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await openChrome();
    const first = {
      epicId: "epic-far",
      chatId: "chat-far",
      hostId: "host-far",
    };
    const other = { ...first, chatId: "chat-near" };
    const returnTo = (target: typeof first) => {
      act(() => voice().sessionConnecting(target, BOT_NAME));
      fireEvent.click(screen.getByTestId("header-call-return"));
    };
    const chatsOpen = () => openedChats().map((chat) => chat.chatId);
    returnTo(first);
    await waitFor(() => expect(focusedChat()?.chatId).toBe(first.chatId));
    returnTo(other);
    await waitFor(() => expect(focusedChat()?.chatId).toBe(other.chatId));
    expect(chatsOpen()).toEqual([first.chatId, other.chatId]);

    returnTo(first);

    await waitFor(() => expect(focusedChat()?.chatId).toBe(first.chatId));
    expect(chatsOpen()).toEqual([first.chatId, other.chatId]);

    const open = focusedChat();
    if (open === null) throw new Error("no chat tile is focused");
    act(() =>
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(open.tabId, open.paneId, open.instanceId),
    );
    expect(chatsOpen()).toEqual([other.chatId]);

    returnTo(first);

    await waitFor(() => expect(focusedChat()?.chatId).toBe(first.chatId));
    expect(chatsOpen().toSorted()).toEqual([first.chatId, other.chatId]);
  });
});
