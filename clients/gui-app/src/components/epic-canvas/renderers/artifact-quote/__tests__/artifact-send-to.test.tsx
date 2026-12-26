import "../../../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";

import {
  ArtifactToolbar,
  buildArtifactExtensions,
  deriveCollabUser,
} from "@/editor-core";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

import { ArtifactSendTo } from "../artifact-send-to";

// Showing the chat the quote went to is a navigation into the canvas, which
// needs a router; the button is what is under test, so the open is recorded.
const tileNavigation = vi.hoisted(() => ({
  openTile:
    vi.fn<(intent: { readonly node: { readonly id: string } }) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

const EPIC_ID = "artifact-epic";
const VIEW_TAB_ID = "view-tab";
const ARTIFACT_ID = "spec-1";
const SELECTED_TEXT = "hello world";

function bot(id: string, createdAt: number) {
  return chatProjection(id, { chatKind: "bot", title: id, createdAt });
}

function mountEditor(): Editor {
  const doc = new Y.Doc();
  return new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment: doc.getXmlFragment("default"),
      awareness: new Awareness(doc),
      user: deriveCollabUser({ userName: "T", email: "t@x.io" }),
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
}

function renderSelectionBar(
  handle: OpenEpicStoreHandle,
  editor: Editor,
  canAct: () => boolean,
): void {
  render(
    <EpicSessionContext.Provider value={handle}>
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={null}
          sendToAction={{
            render: (menuContainer) => (
              <ArtifactSendTo
                epicId={EPIC_ID}
                viewTabId={VIEW_TAB_ID}
                artifactId={ARTIFACT_ID}
                artifactKind="spec"
                editor={editor}
                menuContainer={menuContainer}
                canAct={canAct}
              />
            ),
          }}
          suppressBubbleMenu={false}
          dock={null}
        />
      </EditorContext.Provider>
    </EpicSessionContext.Provider>,
  );
}

/**
 * The bar floats under an ancestor the accessible name algorithm treats as
 * hidden, so its controls are read by their own label or text.
 */
async function selectionBar(): Promise<HTMLElement> {
  return waitFor(() => {
    const bar = screen.queryByRole("toolbar", { hidden: true });
    if (bar === null) throw new Error("the selection bar is not shown yet");
    return bar;
  });
}

function control(bar: HTMLElement, label: RegExp): HTMLElement {
  const found = within(bar)
    .getAllByRole("button", { hidden: true })
    .find((button) =>
      label.test(button.getAttribute("aria-label") ?? button.textContent),
    );
  if (found === undefined) throw new Error(`no control matching ${label}`);
  return found;
}

function listRow(menu: HTMLElement, text: string): HTMLElement {
  const found = within(menu)
    .getAllByRole("menuitem", { hidden: true })
    .find((row) => row.textContent === text);
  if (found === undefined) throw new Error(`no list row reading ${text}`);
  return found;
}

function draftOf(chatId: string): string {
  const draft =
    useComposerDraftStore.getState().drafts[
      chatDraftKey({ epicId: EPIC_ID, chatId })
    ];
  return JSON.stringify(draft?.content ?? null);
}

let editor: Editor | null = null;

function selectedEditor(): Editor {
  editor = mountEditor();
  editor.commands.setContent(SELECTED_TEXT);
  editor.commands.selectAll();
  return editor;
}

beforeEach(() => {
  tileNavigation.openTile.mockReset();
  useComposerDraftStore.setState({ drafts: {} });
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
  useNewConversationModalOpenStore.getState().close();
});

afterEach(() => {
  cleanup();
  editor?.destroy();
  editor = null;
  coolAllEpics();
});

describe("Send to in a markdown artifact's selection bar", () => {
  it("quotes the selection into the bot the main part names and shows that chat", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", 1),
      bot("bot-second", 2),
    ]);
    renderSelectionBar(handle, selectedEditor(), () => true);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /^Send to\s*bot-first$/));

    expect(draftOf("bot-first")).toContain(SELECTED_TEXT);
    expect(draftOf("bot-first")).toContain(ARTIFACT_ID);
    expect(draftOf("bot-second")).toBe("null");
    expect(tileNavigation.openTile).toHaveBeenCalledOnce();
    expect(tileNavigation.openTile.mock.calls[0][0].node.id).toBe("bot-first");
  });

  it("opens its list inside the bar and quotes into the recipient picked from it", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", 1),
      bot("bot-second", 2),
    ]);
    renderSelectionBar(handle, selectedEditor(), () => true);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /Choose who to send to/));
    const menu = await screen.findByRole("menu", { hidden: true });

    // The list stays inside the bar, so moving focus into it does not read as
    // leaving the bar and closing it.
    expect(bar.contains(menu)).toBe(true);
    await userEvent.click(listRow(menu, "bot-second"));

    expect(draftOf("bot-second")).toContain(SELECTED_TEXT);
    expect(draftOf("bot-first")).toBe("null");
    expect(tileNavigation.openTile.mock.calls[0][0].node.id).toBe("bot-second");
  });

  it("lets a bot on any computer receive, as an artifact is on every one", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      chatProjection("bot-away", {
        chatKind: "bot",
        title: "bot-away",
        hostId: "another-host",
      }),
    ]);
    renderSelectionBar(handle, selectedEditor(), () => true);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /^Send to\s*bot-away$/));

    expect(draftOf("bot-away")).toContain(SELECTED_TEXT);
  });

  it("starts a new bot with the quote when no bot is in the task", async () => {
    const handle = warmSendToTask(EPIC_ID, []);
    renderSelectionBar(handle, selectedEditor(), () => true);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /^New bot$/));

    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: EPIC_ID,
      tabId: VIEW_TAB_ID,
      placement: null,
      parentId: null,
      hostId: null,
    });
  });

  it("sends nothing while the tile may not act", async () => {
    const handle = warmSendToTask(EPIC_ID, [
      bot("bot-first", 1),
      bot("bot-second", 2),
    ]);
    renderSelectionBar(handle, selectedEditor(), () => false);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /^Send to\s*bot-first$/));
    await userEvent.click(control(bar, /Choose who to send to/));
    await userEvent.click(
      listRow(await screen.findByRole("menu", { hidden: true }), "bot-second"),
    );

    expect(draftOf("bot-first")).toBe("null");
    expect(draftOf("bot-second")).toBe("null");
    expect(tileNavigation.openTile).not.toHaveBeenCalled();
  });

  it("takes the bar away once the quote has gone", async () => {
    const handle = warmSendToTask(EPIC_ID, [bot("bot-first", 1)]);
    renderSelectionBar(handle, selectedEditor(), () => true);
    const bar = await selectionBar();

    await userEvent.click(control(bar, /^Send to\s*bot-first$/));

    await waitFor(() => {
      expect(screen.queryByRole("toolbar", { hidden: true })).toBeNull();
    });
  });
});
