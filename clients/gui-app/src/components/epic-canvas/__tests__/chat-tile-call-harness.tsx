/** The chat tile of a bot that can be called, for the `chat-tile-call*` suites. */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, vi } from "vitest";
import { ComposerRows } from "./chat-tile-call-composer-rows";
import { layout } from "./chat-tile-call-mock-state";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createEpicSessionTestHarness } from "./test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

export const BOT_NAME = "CI bot";
export const OTHER_BOT_ID = "chat-bot";
export const TARGET: CallTarget = {
  epicId: EPIC_ID,
  chatId: CHAT_ARTIFACT.id,
  hostId: CHAT_ARTIFACT.hostId,
};

export const start = vi.fn<(target: CallTarget, title: string) => void>();
export const end = vi.fn<() => void>();
export const setMuted = vi.fn<(muted: boolean) => void>();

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

export async function openTile(tileChat: TileChat) {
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

export function voice() {
  return useVoiceSessionStore.getState();
}

/** The controller's write for a press: a call dialing from this chat. */
export function dial(target: CallTarget): void {
  act(() => {
    voice().sessionConnecting(target, BOT_NAME);
  });
}

/** The same call, connected. */
export function connect(): void {
  act(() => {
    useVoiceSessionStore.setState({ phase: "live" });
  });
}

export function callButton(): HTMLElement | null {
  return screen.queryByTestId("composer-call");
}

/** The toolbar's items by test id: everything when idle, only Send in a call. */
export function toolbarItems(): ReadonlyArray<string> {
  return [...document.querySelectorAll('[data-testid^="toolbar-item-"]')].map(
    (item) => item.getAttribute("data-testid") ?? "",
  );
}

export function barState(): string {
  return screen.getByTestId("composer-call-state").textContent;
}

/** The layout editor's Composer rows, in a session, beside the mounted tile. */
export function openEditor(): void {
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

export function pressCallDisplay(label: "Shown" | "Hidden"): void {
  const control = screen.getByRole("radiogroup", { name: "Call display" });
  fireEvent.click(within(control).getByRole("radio", { name: label }));
}

export function resetCallTileTest(): void {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  resetQueueEditTileTest();
  hostState.spokenSendSupported = true;
  hostState.turnRunning = false;
  layout.phone = false;
  layout.keyboardUp = false;
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  useVoiceSessionStore.setState({
    availability: "live",
    driver: { start, startLanding: () => undefined, end, setMuted },
  });
}

export function cleanUpCallTileTest(): void {
  act(() => useLayoutEditorStore.getState().endSession());
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  cleanUpQueueEditTileTest();
  taskRecords.teardown();
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  start.mockReset();
  end.mockReset();
  setMuted.mockReset();
}
