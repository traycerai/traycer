import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import {
  useCollabTileEditor,
  type EditorHandoff,
} from "@/components/epic-canvas/renderers/use-collab-tile-editor";
import { Awareness } from "y-protocols/awareness";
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
import { ArtifactQuotePopover } from "@/components/epic-canvas/renderers/artifact-quote/artifact-quote-popover";
import type { ArtifactQuoteSnapshot } from "@/components/epic-canvas/renderers/artifact-quote/artifact-quote-snapshot";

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

  it("anchors to the frozen excerpt after a local transaction and a real handoff in one batch", async () => {
    function body(...texts: string[]) {
      const doc = new Y.Doc();
      const fragment = doc.getXmlFragment("default");
      fragment.insert(
        0,
        texts.map((text) => {
          const paragraph = new Y.XmlElement("paragraph");
          paragraph.insert(0, [new Y.XmlText(text)]);
          return paragraph;
        }),
      );
      return { doc, fragment, awareness: new Awareness(doc) };
    }
    const first = body("quote text");
    const next = body("Another", "Peer block", "quote text");
    const registration: { current: EditorHandoff | null } = { current: null };
    const user = { name: "Synthetic", color: "#112233" };
    const hook = renderHook(() =>
      useCollabTileEditor({
        ...first,
        user,
        editable: true,
        onCommentShortcut: null,
        anchorScope: null,
        placeholderText: "Write",
        titlePlaceholderText: "Title",
        registerHandoff: (handoff) => {
          registration.current = handoff;
          return () => {
            registration.current = null;
          };
        },
      }),
    );
    await waitFor(() => expect(hook.result.current).not.toBeNull());
    const retained = hook.result.current;
    if (retained === null || registration.current === null)
      throw new Error("Missing handoff");
    const handoff = registration.current;
    editor.destroy();
    editor = retained;
    const picker = render(
      <EpicSessionContext.Provider value={epicHandle}>
        <QuotePickerHost />
      </EpicSessionContext.Provider>,
    );
    await screen.findByRole("menu");
    const coords = vi.spyOn(editor.view, "coordsAtPos").mockReturnValue({
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    });
    const paragraph = editor.schema.nodes.paragraph.create(
      null,
      editor.schema.text("Peer block"),
    );
    try {
      act(() => {
        editor.view.dispatch(editor.state.tr.insert(0, paragraph));
        expect(handoff.drain()).toBe(true);
        const prepared = handoff.prepareInstall(next);
        if (prepared === null) throw new Error("Missing proposal");
        prepared.install();
      });
      expect(onDone).not.toHaveBeenCalled();
      expect(editor.state.doc.textBetween(22, 24)).toBe("qu");
      const reference = floatingHarness.autoUpdate.mock.calls.at(-1)?.[0];
      if (reference === undefined || !("getBoundingClientRect" in reference))
        throw new Error("Missing quote anchor");
      coords.mockClear();
      reference.getBoundingClientRect();
      const offsets = coords.mock.calls.map(([from]) => from);
      expect(offsets).toEqual([22, 24]);
    } finally {
      picker.unmount();
      coords.mockRestore();
      hook.unmount();
      first.doc.destroy();
      next.doc.destroy();
    }
  });
});
