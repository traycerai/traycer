import "../../../../../../__tests__/test-browser-apis";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Terminal } from "@xterm/xterm";

import {
  SESSION_HOST_ID,
  warmSendToTask,
} from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

import { TerminalQuoteOverlay } from "../terminal-quote-overlay";

// Showing the chat the quote went to is a navigation into the canvas, which
// needs a router; the overlay is what is under test, so the open is recorded.
const tileNavigation = vi.hoisted(() => ({
  openTile:
    vi.fn<(intent: { readonly node: { readonly id: string } }) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

const EPIC_ID = "terminal-epic";
const VIEW_TAB_ID = "view-tab";
const TERMINAL_HOST = SESSION_HOST_ID;
const OTHER_HOST = "host-b";
const SELECTED_TEXT = "error: build failed";

function bot(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(id, {
    chatKind: "bot",
    title: id,
    hostId: TERMINAL_HOST,
    ...overrides,
  });
}

/**
 * A real xterm engine whose selection the renderer would hold. Opening one
 * needs a canvas context jsdom does not have, so the reads the renderer backs
 * answer for the drag the person made; everything else is the engine's own.
 */
function terminalWithSelection(): Terminal {
  const term = new Terminal();
  const element = document.body.appendChild(document.createElement("div"));
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  element.append(screen);
  vi.spyOn(term, "element", "get").mockReturnValue(element);
  vi.spyOn(term, "hasSelection").mockReturnValue(true);
  vi.spyOn(term, "getSelection").mockReturnValue(SELECTED_TEXT);
  vi.spyOn(term, "getSelectionPosition").mockReturnValue({
    start: { x: 0, y: 0 },
    end: { x: SELECTED_TEXT.length, y: 0 },
  });
  return term;
}

/** The drag that makes the selection: pressed in the pane, released outside. */
function dragSelection(term: Terminal): void {
  act(() => {
    term.element?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
}

function renderOverlay(handle: OpenEpicStoreHandle, term: Terminal): void {
  const paneRef = createRef<HTMLElement>();
  const pane = document.body.appendChild(document.createElement("div"));
  paneRef.current = pane;
  render(
    <EpicSessionContext.Provider value={handle}>
      <TabHostContext.Provider value={TERMINAL_HOST}>
        <TerminalQuoteOverlay
          epicId={EPIC_ID}
          viewTabId={VIEW_TAB_ID}
          terminalId="terminal-1"
          terminalHostId={TERMINAL_HOST}
          terminalTitle="zsh"
          terminalCwd="/repo"
          term={term}
          paneRef={paneRef}
        />
      </TabHostContext.Provider>
    </EpicSessionContext.Provider>,
  );
}

function draftOf(chatId: string): string {
  const draft =
    useComposerDraftStore.getState().drafts[
      chatDraftKey({ epicId: EPIC_ID, chatId })
    ];
  return JSON.stringify(draft?.content ?? null);
}

beforeEach(() => {
  tileNavigation.openTile.mockReset();
  useComposerDraftStore.setState({ drafts: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
  useNewConversationModalOpenStore.getState().close();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("the Send to button over a terminal selection", () => {
  it("sends the selected text to the bot the main part names and shows that chat", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", { createdAt: 1 }),
      bot("bot-second", { createdAt: 2 }),
    ]);
    const term = terminalWithSelection();
    renderOverlay(handle, term);
    dragSelection(term);

    await userEvent.click(
      await screen.findByRole("button", { name: /^Send to\s*bot-first$/ }),
    );

    expect(draftOf("bot-first")).toContain(SELECTED_TEXT);
    expect(draftOf("bot-second")).toBe("null");
    expect(tileNavigation.openTile).toHaveBeenCalledOnce();
    expect(tileNavigation.openTile.mock.calls[0][0].node.id).toBe("bot-first");
    // The person has gone to the chat, so the control leaves.
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("sends to the recipient picked from the list, a thread included", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", { createdAt: 1 }),
      chatProjection("thread-first", {
        chatKind: "thread",
        threadOf: "bot-first",
        title: "A thread",
        hostId: TERMINAL_HOST,
      }),
    ]);
    const term = terminalWithSelection();
    renderOverlay(handle, term);
    dragSelection(term);

    await userEvent.click(
      await screen.findByRole("button", { name: "Choose who to send to" }),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: /A thread/ }));

    expect(draftOf("thread-first")).toContain(SELECTED_TEXT);
    expect(draftOf("bot-first")).toBe("null");
    expect(tileNavigation.openTile.mock.calls[0][0].node.id).toBe(
      "thread-first",
    );
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("never names a bot on another computer, and lists it greyed", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-away", { createdAt: 1, hostId: OTHER_HOST }),
      bot("bot-here", { createdAt: 2 }),
    ]);
    const term = terminalWithSelection();
    renderOverlay(handle, term);
    dragSelection(term);

    expect(
      await screen.findByRole("button", { name: /^Send to\s*bot-here$/ }),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
    const away = screen.getByRole("menuitem", { name: /bot-away/ });
    expect(away.textContent).toBe("bot-awayOn a different host");
    expect(away.getAttribute("data-disabled")).not.toBeNull();
  });

  it("starts a new bot on the terminal's computer when no bot can receive", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-away", { hostId: OTHER_HOST }),
    ]);
    const term = terminalWithSelection();
    renderOverlay(handle, term);
    dragSelection(term);

    await userEvent.click(
      await screen.findByRole("button", { name: "New bot" }),
    );

    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: EPIC_ID,
      tabId: VIEW_TAB_ID,
      placement: null,
      parentId: null,
      hostId: TERMINAL_HOST,
    });
    expect(draftOf("bot-away")).toBe("null");
    expect(tileNavigation.openTile).not.toHaveBeenCalled();
  });

  it("keeps the control while its list is open: Escape closes the list first, and the control on a second press", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", { createdAt: 1 }),
    ]);
    const term = terminalWithSelection();
    renderOverlay(handle, term);
    dragSelection(term);
    const control = () =>
      screen.queryByRole("button", { name: /^Send to\s*bot-first$/ });
    expect(
      await screen.findByRole("button", { name: /^Send to/ }),
    ).toBeTruthy();

    await userEvent.click(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
    expect(screen.queryByRole("menu")).not.toBeNull();
    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(control()).not.toBeNull();

    await userEvent.keyboard("{Escape}");
    expect(control()).toBeNull();
  });

  describe("after a pick from the list, which takes the control away with the list still open", () => {
    // The pick unmounts the control in the same step that closes its list, so
    // the list can never report itself closed. The next selection in the same
    // terminal must still be dismissed at the first attempt.
    async function selectAgainAfterAPick() {
      const handle = warmSendToTask(EPIC_ID, [
        bot("bot-first", { createdAt: 1 }),
      ]);
      const term = terminalWithSelection();
      renderOverlay(handle, term);
      dragSelection(term);
      await userEvent.click(
        await screen.findByRole("button", { name: "Choose who to send to" }),
      );
      await userEvent.click(
        screen.getByRole("menuitem", { name: "bot-first" }),
      );
      expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();

      dragSelection(term);
      expect(
        await screen.findByRole("button", { name: /^Send to\s*bot-first$/ }),
      ).toBeTruthy();
    }

    it("is dismissed by Escape on the first press", async () => {
      await selectAgainAfterAPick();

      await userEvent.keyboard("{Escape}");

      expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    });

    it("is dismissed by a click elsewhere on the first try", async () => {
      await selectAgainAfterAPick();

      await userEvent.click(document.body);

      expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    });
  });
});
