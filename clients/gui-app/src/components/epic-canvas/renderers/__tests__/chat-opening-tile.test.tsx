/**
 * A new task's first chat while its first message waits for a sandbox, drawn
 * through `renderTile`: the real composer, editor, stores and held send. The
 * host and control plane reads are the pending-send fixture's.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  RUNNER_HOST,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  SURFACE,
  mocks,
  seed,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/restored-chat-composer";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { setMobileApp } from "@/lib/mobile-app";
import { deliverOpeningSend } from "@/lib/sandboxes/opening-send-delivery";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import {
  clearOpeningSends,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserSessionsHostBoundary: (props: { readonly children: ReactNode }) =>
    props.children,
}));

// The mention and slash menus need a host runtime.
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersion: () => null,
  }),
);
// The task-wide profile switch writes through a mutation the fixture's chat
// mutations mock does not have.
vi.mock(
  "@/components/chat/composer/use-task-profile-rate-limit-switch",
  () => ({
    useTaskProfileRateLimitSwitch: () => ({
      affectedChatCount: 0,
      switchOtherTaskChats: () => undefined,
    }),
  }),
);
// Dictation reads a host client the fixture stubs only in part.
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
// The fixture's directory stub lists hosts and names no computer of its own.
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));

const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
const SEND_OFF = "You can send once your first message is delivered";

const NODE: ChatOpeningTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: "opening-tile",
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

function paneTiles(): ReadonlyArray<string> {
  const root = useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.root;
  return root?.kind === "pane" ? root.tabInstanceIds : [];
}

/** The tile's pane, holding `node` as desktop or Back would restore it. */
function holdInPane(node: ChatOpeningTileRef): void {
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useEpicCanvasStore.setState({
    canvasByTabId: {
      "tab-1": {
        root: pane("pane-1", [node.instanceId]),
        activePaneId: "pane-1",
        tilesByInstanceId: { [node.instanceId]: node },
        sizesByGroupId: {},
      },
    },
  });
}

function record(): void {
  recordOpeningSend({
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: NODE.instanceId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
}

function tile(
  node: ChatOpeningTileRef,
  presentation: EpicSessionPresentation | null,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <EpicSessionPresentationContext value={presentation}>
            {renderTile({
              node,
              viewTabId: "tab-1",
              tileId: "pane-1",
              epicId: "epic-1",
              isActive: true,
            })}
          </EpicSessionPresentationContext>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

async function editor(): Promise<HTMLElement> {
  const found = await screen.findByTestId("composer-editor");
  await vi.waitFor(() => expect(editorOf(found).isInitialized).toBe(true));
  return found;
}

beforeEach(() => {
  clearOpeningSends();
  seed({ ...SEEDED, phase: "creating", created: false });
  holdInPane(NODE);
  record();
});

afterEach(() => {
  cleanup();
  clearOpeningSends();
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
});

describe("the tile of a chat that is opening", () => {
  it("draws the message, one status line and a box for the next message with no pickers", async () => {
    render(tile(NODE, null));
    const box = await editor();

    expect(screen.getByText("fix the login bug")).toBeTruthy();
    expect(await screen.findAllByTestId("sandbox-setup-line")).toHaveLength(1);
    expect(
      box.querySelector('[data-placeholder="Write your next message"]'),
    ).not.toBeNull();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("says why Send is off when Enter is pressed, and sends nothing", async () => {
    render(tile(NODE, null));
    const box = await editor();
    typeInto(box, "and the tests");
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.keyDown(box, { key: "Enter" });

    expect(screen.getByRole("tooltip").textContent).toBe(SEND_OFF);
    expect(mocks.createChatCalls).toHaveLength(0);
    expect(editorOf(box).getText()).toBe("and the tests");
  });

  it("gives no reason once the person stopped the message", async () => {
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        [SEND_ID]: { ...state.sends[SEND_ID], stopRequested: true },
      },
    }));
    render(tile(NODE, null));
    const box = await editor();
    typeInto(box, "and the tests");

    fireEvent.keyDown(box, { key: "Enter" });

    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.queryByText(SEND_OFF)).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled,
    ).toBe(true);
  });

  it("keeps the text and the caret while the tile is not mounted", async () => {
    const first = render(tile(NODE, null));
    const box = await editor();
    typeInto(box, "and the tests");
    act(() => {
      editorOf(box).commands.setTextSelection(4);
    });
    first.unmount();

    render(tile(NODE, null));
    const again = await editor();

    expect(editorOf(again).getText()).toBe("and the tests");
    expect(editorOf(again).state.selection.from).toBe(4);
  });

  it("lets the box be typed in, but not the status buttons, while the task's session is establishing", async () => {
    render(
      tile(NODE, {
        kind: "establishing",
        targetHostId: null,
        originalHostId: null,
        retry: () => undefined,
        openOnOriginalHost: () => undefined,
      }),
    );
    const box = await editor();

    typeInto(box, "typed meanwhile");

    expect(editorOf(box).getText()).toBe("typed meanwhile");
    expect(box.closest("[inert]")).toBeNull();
    const line = await screen.findByTestId("sandbox-setup-line");
    expect(line.closest("[inert]")).not.toBeNull();
  });
});

describe("the computer named under the box, once the person pressed Stop", () => {
  it.each([
    ["says it is stopping", false, "Stopping"],
    ["keeps the computer's own state after a failure", true, "Awake"],
  ])("%s", async (_name, failed, word) => {
    // A create that has answered, so the computer is in the sandbox list.
    seed(SEEDED);
    usePendingSandboxSendStore.setState((state) => ({
      sends: {
        [SEND_ID]: { ...state.sends[SEND_ID], stopRequested: true },
      },
    }));
    if (failed)
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "failed", code: "boot-failed", step: "booting" },
      });

    render(tile(NODE, null));

    const host = await screen.findByTestId("opening-send-host");
    expect(host.textContent).toContain(word);
  });
});

describe("a tile that has nothing to draw", () => {
  it.each([
    ["whose record is gone", NODE, false],
    ["that is a copy of the record's", { ...NODE, instanceId: "copy" }, true],
  ])("leaves its pane: one %s", (_name, node, recorded) => {
    if (!recorded) clearOpeningSends();
    holdInPane(node);

    render(tile(node, null));

    expect(paneTiles()).toEqual([]);
    expect(screen.queryByTestId("chat-opening-tile")).toBeNull();
  });
});

/**
 * The box the chat draws in the opening's place. Without its pickers, which
 * need a host runtime this harness does not mount.
 */
const CHAT_BOX: OpeningComposerPreLive = {
  isActive: true,
  settingsSeed: PICKED_SETTINGS,
  workspaceControls: null,
  onSubmitMessage: null,
  topSpacing: "normal",
  restoredDraft: {
    mayEdit: () => true,
    unsent: {
      start: null,
      startSelection: null,
      hold: () => undefined,
      holdSelection: () => undefined,
      placeholder: null,
      sendOnly: true,
    },
  },
  sendDisabled: false,
  sendDisabledHint: null,
  sendDisabledNotice: "toast",
  activeTurnStatus: null,
  stopDisabled: true,
};

function chatBox() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TooltipProvider delayDuration={0}>
          <TabHostProvider hostId={SANDBOX_HOST}>
            <OpeningChatComposerOwner
              tile={{
                epicId: "epic-1",
                chatId: CHAT_ID,
                viewTabId: "tab-1",
                tileInstanceId: "chat-tile",
              }}
              hostId={SANDBOX_HOST}
              preLive={CHAT_BOX}
              topJoin={null}
              routeMatches
              presented
              liveReadOnly={false}
              composing={false}
            >
              {null}
            </OpeningChatComposerOwner>
          </TabHostProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

describe("focus at delivery, on a phone", () => {
  beforeEach(() => {
    setMobileApp(true);
  });

  afterEach(() => {
    setMobileApp(false);
  });

  it.each([
    ["takes the focus the opening's box had", true],
    ["does not raise the keyboard when the opening's box had no focus", false],
  ])("the chat's new box %s", async (_name, focused) => {
    const opening = render(tile(NODE, null));
    const box = await editor();
    if (focused) act(() => box.focus());

    act(() => {
      deliverOpeningSend({
        chatId: CHAT_ID,
        hostId: SANDBOX_HOST,
        userId: "user-1",
      });
    });
    opening.unmount();
    render(chatBox());
    const next = await editor();
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(document.activeElement === next).toBe(focused);
  });
});
