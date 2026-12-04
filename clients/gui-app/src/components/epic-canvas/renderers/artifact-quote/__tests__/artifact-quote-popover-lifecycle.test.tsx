import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import { notifyEditorHandoff } from "@/editor-core/editor-handoff-events";
import * as Y from "yjs";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";

import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { ArtifactQuotePopover } from "../artifact-quote-popover";
import type { ArtifactQuoteSnapshot } from "../artifact-quote-snapshot";

const floatingHarness = vi.hoisted(() => ({
  computePosition: vi.fn<typeof import("@floating-ui/dom").computePosition>(),
  autoUpdate: vi.fn<typeof import("@floating-ui/dom").autoUpdate>(),
}));

vi.mock("@floating-ui/dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@floating-ui/dom")>();
  return {
    ...actual,
    computePosition: floatingHarness.computePosition,
    autoUpdate: floatingHarness.autoUpdate,
  };
});

vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-selection", () => ({
  useSidebarChatOrder: () => [],
}));

vi.mock("@/stores/epics/canvas/store", () => ({
  useOpenTileContentIds: () => [],
}));

const EPIC_ID = "epic-quote-lifecycle";
const VIEW_TAB_ID = "view-quote-lifecycle";
const quoteSnapshot: ArtifactQuoteSnapshot = {
  from: 1,
  to: 3,
  blocks: [{ type: "paragraph", content: [{ type: "text", text: "qu" }] }],
};

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

let editor: Editor;
let epicHandle: OpenEpicStoreHandle;
const onDone = vi.fn();
const onSendToChat = vi.fn();
const onSendToNewChat = vi.fn();

function QuotePickerHost(props: { readonly blocked?: boolean }) {
  const [editorViewMounted, setEditorViewMounted] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(true);
  return (
    <section data-testid="quote-picker-parent">
      <button type="button" onClick={() => setEditorViewMounted(false)}>
        Unmount editor view
      </button>
      <button type="button" onClick={() => setEditorViewMounted(true)}>
        Remount editor view
      </button>
      {editorViewMounted ? <EditorContent editor={editor} /> : null}
      {pickerOpen ? (
        <ArtifactQuotePopover
          epicId={EPIC_ID}
          viewTabId={VIEW_TAB_ID}
          editor={editor}
          snapshot={quoteSnapshot}
          inert={props.blocked}
          canAct={() => props.blocked !== true}
          onSendToChat={onSendToChat}
          onSendToNewChat={onSendToNewChat}
          onDone={() => {
            onDone();
            setPickerOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

describe("ArtifactQuotePopover editor-view lifecycle", () => {
  beforeEach(() => {
    floatingHarness.computePosition.mockReset();
    floatingHarness.computePosition.mockResolvedValue({
      x: 12,
      y: 24,
      placement: "bottom-start",
      strategy: "absolute",
      middlewareData: {},
    });
    floatingHarness.autoUpdate.mockReset();
    floatingHarness.autoUpdate.mockImplementation(
      (_reference, _floating, update) => {
        update();
        return () => undefined;
      },
    );
    onDone.mockReset();
    onSendToChat.mockReset();
    onSendToNewChat.mockReset();
    epicHandle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "user-1",
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    editor = new Editor({
      extensions: [StarterKit],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "quote text" }],
          },
        ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    if (!editor.isDestroyed) editor.destroy();
    epicHandle.dispose();
  });

  it("keeps its quote anchor on the same text after a handoff", async () => {
    render(
      <EpicSessionContext.Provider value={epicHandle}>
        <QuotePickerHost />
      </EpicSessionContext.Provider>,
    );
    await screen.findByRole("menu");
    const previous = editor.state.doc;
    const coords = vi
      .spyOn(editor.view, "coordsAtPos")
      .mockReturnValue({ left: 0, right: 0, top: 0, bottom: 0 });
    const first = new Y.Doc();
    const next = new Y.Doc();
    const paragraph = editor.schema.nodes.paragraph.create(
      null,
      editor.schema.text("Peer block"),
    );
    act(() => {
      editor.view.updateState(
        editor.state.apply(editor.state.tr.insert(0, paragraph)),
      );
      notifyEditorHandoff(editor, {
        previous,
        outgoing: first,
        successor: next,
      });
    });
    expect(onDone).not.toHaveBeenCalled();
    const reference = floatingHarness.autoUpdate.mock.calls.at(-1)?.[0];
    expect(reference).toBeDefined();
    if (reference !== undefined && "getBoundingClientRect" in reference)
      reference.getBoundingClientRect();
    expect(coords).toHaveBeenCalledWith(13);
    expect(editor.state.doc.textBetween(13, 15)).toBe("qu");
    first.destroy();
    next.destroy();
  });

  it("keeps a blocked picker open without sending to chat", async () => {
    render(
      <EpicSessionContext.Provider value={epicHandle}>
        <QuotePickerHost blocked />
      </EpicSessionContext.Provider>,
    );
    const menu = await screen.findByRole("menu", { hidden: true });
    expect(menu.closest("[inert]")).not.toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "New chat", hidden: true }),
    );
    expect(onSendToNewChat).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(document.body.contains(menu)).toBe(true);
  });

  it("removes the actual Radix portal when the view unmounts and stays closed on remount", async () => {
    render(
      <EpicSessionContext.Provider value={epicHandle}>
        <QuotePickerHost />
      </EpicSessionContext.Provider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    const menu = await screen.findByRole("menu");
    expect(window.getComputedStyle(menu).visibility).toBe("visible");
    expect(window.getComputedStyle(menu).display).not.toBe("none");
    expect(document.body.querySelector('[role="menu"]')).toBe(menu);
    const newChat = screen.getByRole("menuitem", { name: "New chat" });
    expect(window.getComputedStyle(newChat).visibility).toBe("visible");

    fireEvent.click(
      screen.getByRole("button", { name: "Unmount editor view" }),
    );

    expect(screen.queryByTestId("quote-picker-parent")).not.toBeNull();
    // Query the portal node itself: `queryByRole` would miss a menu hidden by
    // the old wrapper-style visibility toggle while it remained mounted.
    await waitFor(() => {
      expect(document.body.querySelector('[role="menu"]')).toBeNull();
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Remount editor view" }),
      );
      await Promise.resolve();
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
