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

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { fixTablesKey, TableMap } from "@tiptap/pm/tables";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import type { CollaborationBinding } from "@/editor-core/prepare-collaboration-transaction";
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

function QuotePickerHost(props: { readonly snapshot?: ArtifactQuoteSnapshot; readonly blocked?: boolean }) {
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
          snapshot={props.snapshot ?? quoteSnapshot}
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

function element(
  name: string,
  children: readonly Y.XmlElement[],
): Y.XmlElement {
  const node = new Y.XmlElement(name);
  node.insert(0, [...children]);
  return node;
}

function paragraph(text: string): Y.XmlElement {
  const node = new Y.XmlElement("paragraph");
  if (text !== "") node.insert(0, [new Y.XmlText(text)]);
  return node;
}

function cloneBody(source: Y.Doc): CollaborationBinding {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return {
    doc,
    fragment: doc.getXmlFragment("default"),
    awareness: new Awareness(doc),
  };
}

async function openTile(
  binding: CollaborationBinding,
  scroller: HTMLDivElement,
) {
  const registration: { handoff: EditorHandoff | null } = { handoff: null };
  const hook = renderHook(() =>
    useCollabTileEditor({
      ...binding,
      editable: true,
      user: { name: "Synthetic", color: "#112233" },
      onCommentShortcut: null,
      anchorScope: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
      scrollContainerRef: { current: scroller },
      registerHandoff(handoff) {
        registration.handoff = handoff;
        return () => {
          registration.handoff = null;
        };
      },
    }),
  );
  await waitFor(() =>
    expect(hook.result.current?.state.doc.child(1).type.name).toBe("table"),
  );
  const editor = hook.result.current;
  const handoff = registration.handoff;
  if (editor === null || handoff === null)
    throw new Error("Expected a mounted table editor");
  document.body.append(scroller);
  scroller.append(editor.view.dom);
  return { editor, handoff, hook };
}

function selectCell(editor: Editor, index: number): void {
  const table = editor.state.doc.child(1);
  const tablePosition = editor.state.doc.child(0).nodeSize;
  editor.commands.setTextSelection(
    tablePosition + TableMap.get(table).map[index] + 3,
  );
}

function lineSeven(doc: ProseMirrorNode): number {
  let position: number | undefined;
  doc.forEach((node, offset) => {
    if (node.textContent === "Line 7") position = offset + 1;
  });
  if (position === undefined) throw new Error("Missing viewport paragraph");
  return position;
}


function quotedRange(doc: ProseMirrorNode): { from: number; to: number } {
  const from = lineSeven(doc);
  return { from, to: from + "Line 7".length };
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


  it("positions the retained quote on its paragraph after a real appended table repair", async () => {
    const base = new Y.Doc();
    const row = (texts: readonly string[]) =>
      element("tableRow", texts.map((text) => element("tableCell", [paragraph(text)])));
    base.getXmlFragment("default").insert(0, [
      paragraph("Reading the artifact"),
      element("table", [row(["Cell A", ""]), row(["Cell C", ""])]),
      ...Array.from({ length: 25 }, (_, index) => paragraph(`Line ${index + 1}`)),
    ]);
    const basis = Y.encodeStateVector(base);
    const outgoing = cloneBody(base);
    const peer = cloneBody(base);
    const s1 = document.createElement("div");
    const s2 = document.createElement("div");
    const tile = await openTile(outgoing, s1);
    const peerTile = await openTile(peer, s2);
    editor.destroy();
    editor = tile.editor;
    let successor: CollaborationBinding | undefined;
    let controlBinding: CollaborationBinding | undefined;
    let control: Awaited<ReturnType<typeof openTile>> | undefined;
    const s3 = document.createElement("div");
    try {
      act(() => {
        selectCell(editor, 2);
        expect(editor.commands.addRowAfter()).toBe(true);
        selectCell(peerTile.editor, 1);
        expect(peerTile.editor.commands.deleteColumn()).toBe(true);
      });
      successor = cloneBody(outgoing.doc);
      const frame = Y.encodeStateAsUpdate(peer.doc, basis);
      Y.applyUpdate(successor.doc, frame);
      controlBinding = cloneBody(outgoing.doc);
      control = await openTile(controlBinding, s3);
      const range = quotedRange(editor.state.doc);
      const snapshot: ArtifactQuoteSnapshot = {
        ...range,
        blocks: [{ type: "paragraph", content: [{ type: "text", text: "Line 7" }] }],
      };
      const view = editor.view;
      const coords = vi.spyOn(view, "coordsAtPos").mockReturnValue({
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      });
      const picker = render(
        <EpicSessionContext.Provider value={epicHandle}>
          <QuotePickerHost snapshot={snapshot} />
        </EpicSessionContext.Provider>,
      );
      await screen.findByRole("menu");
      const captured: Array<{ transaction: Transaction; appended: readonly Transaction[] }> = [];
      editor.on("transaction", ({ transaction, appendedTransactions }) => {
        if (readCollaborationRebind(transaction) !== undefined) {
          captured.push({ transaction, appended: appendedTransactions });
        }
      });
      expect(tile.handoff.drain()).toBe(true);
      const prepared = tile.handoff.prepareInstall(successor);
      if (prepared === null) throw new Error("Missing handoff preparation");
      act(() => prepared.install());
      expect(captured).toHaveLength(1);
      const { transaction, appended } = captured[0];
      expect(appended).toHaveLength(1);
      expect(appended[0].getMeta(fixTablesKey)).toEqual({ fixTables: true });
      const rootOnly = [
        transaction.mapping.map(range.from, 1),
        transaction.mapping.map(range.to, -1),
      ];
      const expected = [
        appended[0].mapping.map(rootOnly[0], 1),
        appended[0].mapping.map(rootOnly[1], -1),
      ];
      const finalRange = quotedRange(view.state.doc);
      expect(expected).toEqual([finalRange.from, finalRange.to]);
      expect(rootOnly).not.toEqual(expected);
      expect(onDone).not.toHaveBeenCalled();
      const reference = floatingHarness.autoUpdate.mock.calls.at(-1)?.[0];
      if (reference === undefined || !("getBoundingClientRect" in reference))
        throw new Error("Missing quote anchor");
      coords.mockClear();
      reference.getBoundingClientRect();
      const actual = coords.mock.calls.map(([position]) => position);
      console.log(JSON.stringify({
        before: range,
        rootOnly,
        expected,
        actual,
        finalText: view.state.doc.textBetween(expected[0], expected[1]),
        actualText: view.state.doc.textBetween(actual[0], actual[1]),
      }));
      picker.unmount();
      onDone.mockClear();
      editor = control.editor;
      const controlView = editor.view;
      const controlCoords = vi.spyOn(controlView, "coordsAtPos").mockReturnValue({
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      });
      const ordinaryPicker = render(
        <EpicSessionContext.Provider value={epicHandle}>
          <QuotePickerHost snapshot={snapshot} />
        </EpicSessionContext.Provider>,
      );
      await screen.findByRole("menu");
      const ordinaryDoc = controlBinding.doc;
      act(() => Y.applyUpdate(ordinaryDoc, frame));
      const ordinaryDismissed = onDone.mock.calls.length > 0;
      const ordinaryAnchor = floatingHarness.autoUpdate.mock.calls.at(-1)?.[0];
      if (ordinaryAnchor === undefined || !("getBoundingClientRect" in ordinaryAnchor))
        throw new Error("Missing ordinary quote anchor");
      controlCoords.mockClear();
      if (!ordinaryDismissed) ordinaryAnchor.getBoundingClientRect();
      const ordinaryOffsets = controlCoords.mock.calls.map(([position]) => position);
      console.log(JSON.stringify({
        ordinaryDismissed,
        ordinaryOffsets,
        ordinaryFinalRange: quotedRange(controlView.state.doc),
      }));
      ordinaryPicker.unmount();
      expect(actual).toEqual(expected);
    } finally {
      tile.hook.unmount();
      peerTile.hook.unmount();
      s1.remove();
      s2.remove();
      s3.remove();
      control?.hook.unmount();
      controlBinding?.doc.destroy();
      base.destroy();
      outgoing.doc.destroy();
      peer.doc.destroy();
      successor?.doc.destroy();
    }
  });
});
