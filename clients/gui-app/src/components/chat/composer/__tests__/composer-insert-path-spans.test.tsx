import { useState } from "react";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {
  composerDocumentJson,
  DroppedPathExtension,
} from "../editor/extensions/dropped-path-extension";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../picker/composer-picker-store";
import {
  droppedPathAfterCode,
  droppedPathDocument,
  DROPPED_PATH_RECORD,
} from "./dropped-path-test-support";

afterEach(() => {
  cleanup();
});

/**
 * Exercises `insertPathSpansCommand` (via `ComposerPromptEditorHandle.
 * beginPathInsertion`'s commit closure) against the real TipTap editor /
 * ProseMirror doc used by every composer surface, rather than a mocked
 * editor handle - a fully mocked handle would hide real insertion-order,
 * mark, and undo-step bugs.
 */
describe("insertPathSpansCommand via the real composer editor", () => {
  it("inserts a single path as an inline-code span followed by a trailing plain space", async () => {
    const handleRef = await mountedHandle(undefined);

    act(() => {
      handleRef.current?.beginPathInsertion()?.([
        {
          text: "src/app.ts",
          droppedPath: {
            hostId: "H1",
            hostName: "Ava's Mac",
            path: "/repo/src/app.ts",
            text: "src/app.ts",
          },
        },
      ]);
    });

    expect(pathSpanRuns(handleRef.current)).toEqual([
      { text: "src/app.ts", code: true },
      { text: " ", code: false },
    ]);
    const codeEl = screen.getByText("src/app.ts");
    expect(codeEl.tagName).toBe("CODE");
    expect(codeEl.getAttribute("title")).toBeNull();
    expect(
      handleRef.current?.getJSON().content?.[0]?.content?.[0]?.marks,
    ).toEqual([
      {
        type: "code",
        attrs: {
          droppedPath: {
            hostId: "H1",
            hostName: "Ava's Mac",
            path: "/repo/src/app.ts",
            text: "src/app.ts",
          },
        },
      },
    ]);
  });

  it("inserts multiple paths as separate code spans joined by plain spaces", async () => {
    const handleRef = await mountedHandle(undefined);

    act(() => {
      handleRef.current?.beginPathInsertion()?.([
        { text: "a.ts", droppedPath: null },
        { text: "nested/b.ts", droppedPath: null },
      ]);
    });

    expect(pathSpanRuns(handleRef.current)).toEqual([
      { text: "a.ts", code: true },
      { text: " ", code: false },
      { text: "nested/b.ts", code: true },
      { text: " ", code: false },
    ]);
    expect(
      screen.getAllByText((_content, element) => element?.tagName === "CODE"),
    ).toHaveLength(2);
  });

  it("preserves a selection and inserts at its caret end", async () => {
    const handleRef = await mountedHandle(undefined);

    act(() => {
      handleRef.current?.setContent(paragraphText("abcdef"), {
        from: 2,
        to: 5,
      });
      handleRef.current?.beginPathInsertion()?.([
        { text: "src/app.ts", droppedPath: null },
      ]);
    });

    expect(composerText(handleRef.current)).toBe("abcdsrc/app.ts ef");
    expect(pathSpanRuns(handleRef.current)).toContainEqual({
      text: "src/app.ts",
      code: true,
    });
  });

  it("does nothing for an empty path list", async () => {
    const handleRef = await mountedHandle(undefined);
    const before = handleRef.current?.getJSON();

    act(() => {
      handleRef.current?.beginPathInsertion()?.([]);
    });

    expect(handleRef.current?.getJSON()).toEqual(before);
  });

  it("undoes a multi-path insertion in a single step", async () => {
    const handleRef = await mountedHandle(undefined);
    const before = handleRef.current?.getJSON();

    act(() => {
      handleRef.current?.beginPathInsertion()?.([
        { text: "a.ts", droppedPath: null },
        { text: "b.ts", droppedPath: null },
      ]);
    });
    expect(handleRef.current?.isEmpty()).toBe(false);

    const editorDom = screen.getByTestId("composer-editor");
    fireEvent.keyDown(editorDom, { key: "z", code: "KeyZ", ctrlKey: true });

    // A single undo fully reverts the insertion - proof it was dispatched as
    // one ProseMirror transaction (one chain().insertContent(...).unsetMark(
    // "code").run() call), not one transaction per span.
    expect(handleRef.current?.getJSON()).toEqual(before);
  });

  it("saves and reloads dropped-path facts through the composer handle", async () => {
    const handleRef = await mountedHandle(undefined);
    const saved = droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv");

    act(() => handleRef.current?.setContent(saved, null));

    expect(handleRef.current?.getJSON()).toEqual(saved);
  });

  it("inserts a dropped attachment as the same mention node used by @", async () => {
    const authored = vi.fn();
    const handleRef = await mountedHandle(authored);

    let inserted = false;
    act(() => {
      inserted =
        handleRef.current?.insertMentionAttachment(
          {
            kind: "mention",
            contextType: "spec",
            path: "spec:epic-1/spec-1",
            pathKind: null,
            relPath: null,
            absolutePath: null,
            workspacePath: null,
            label: "Composer spec",
            description: "Drag attachments",
            epicId: "epic-1",
            artifactId: "spec-1",
            artifactType: "spec",
            chatId: null,
            terminalAgentId: null,
            terminalId: null,
            botId: null,
            botTrunkChatId: null,
            status: null,
          },
          "caret",
        ) ?? false;
    });

    expect(inserted).toBe(true);
    expect(authored).toHaveBeenCalledOnce();
    const nodes = handleRef.current?.getJSON().content?.[0]?.content ?? [];
    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.type).toBe("mention");
    expect(nodes[0]?.attrs).toMatchObject({
      contextType: "spec",
      path: "spec:epic-1/spec-1",
      label: "Composer spec",
      artifactId: "spec-1",
    });
    expect(nodes[1]).toEqual({ type: "text", text: " " });
  });
});

describe("dropped-path editor mark lifecycle", () => {
  it("keeps the path as code in an older editor that does not know the facts", () => {
    const editor = new Editor({
      extensions: [StarterKit],
      content: droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
    });
    try {
      expect(editor.getText()).toBe("data/orders.csv");
      expect(editor.getJSON().content[0].content?.[0]?.marks).toEqual([
        { type: "code" },
      ]);
    } finally {
      editor.destroy();
    }
  });

  it.each([
    {
      name: "one character typed inside the path",
      edit: (editor: Editor) =>
        editor.view.dispatch(editor.state.tr.insertText("x", 6)),
    },
    {
      name: "one character deleted from the path",
      edit: (editor: Editor) =>
        editor.view.dispatch(editor.state.tr.delete(6, 7)),
    },
  ])(
    "removes facts after $name and undo restores them with the text",
    ({ edit }) => {
      const editor = new Editor({
        extensions: [StarterKit, DroppedPathExtension],
        content: droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
      });
      try {
        edit(editor);
        expect(editor.getJSON().content[0].content?.[0]?.marks).toEqual([
          { type: "code", attrs: { droppedPath: null } },
        ]);
        expect(
          composerDocumentJson(editor).content?.[0]?.content?.[0]?.marks,
        ).toEqual([{ type: "code" }]);
        expect(editor.commands.undo()).toBe(true);
        expect(composerDocumentJson(editor)).toEqual(
          droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
        );
      } finally {
        editor.destroy();
      }
    },
  );

  it("does not save facts after an edit carrying composition metadata", () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
    });
    try {
      editor.view.dispatch(
        editor.state.tr.insertText("x", 6).setMeta("composition", true),
      );
      expect(
        composerDocumentJson(editor).content?.[0]?.content?.[0]?.marks,
      ).toEqual([{ type: "code" }]);
    } finally {
      editor.destroy();
    }
  });

  it("does not save facts of a path that a composed edit joins to other code", () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: droppedPathAfterCode(),
    });
    try {
      editor.view.dispatch(
        editor.state.tr.delete(4, 5).setMeta("composition", true),
      );
      expect(editor.getText()).toBe("abcdata/orders.csv");
      expect(JSON.stringify(composerDocumentJson(editor))).not.toContain(
        "droppedPath",
      );
    } finally {
      editor.destroy();
    }
  });

  it("does not save facts again once a composed edit is taken back", () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv"),
    });
    try {
      editor.view.dispatch(
        editor.state.tr.insertText("x", 6).setMeta("composition", true),
      );
      editor.view.dispatch(
        editor.state.tr.delete(6, 7).setMeta("composition", true),
      );
      expect(editor.getText()).toBe("data/orders.csv");
      expect(
        composerDocumentJson(editor).content?.[0]?.content?.[0]?.marks,
      ).toEqual([{ type: "code" }]);
    } finally {
      editor.destroy();
    }
  });

  it("clears an edited path's facts when the composition ends, and undo restores them", async () => {
    const secondRecord = {
      ...DROPPED_PATH_RECORD,
      path: "/repo/notes.txt",
      text: "notes.txt",
    };
    const [first] = droppedPathDocument(
      DROPPED_PATH_RECORD,
      "data/orders.csv",
    ).content;
    const [second] = droppedPathDocument(secondRecord, "notes.txt").content;
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              ...first.content,
              { type: "text", text: " " },
              ...second.content,
            ],
          },
        ],
      },
    });
    try {
      fireEvent.compositionStart(editor.view.dom);
      editor.view.dispatch(
        editor.state.tr.insertText("x", 6).setMeta("composition", true),
      );
      fireEvent.compositionEnd(editor.view.dom);
      await waitFor(() => {
        const nodes: JsonContent[] = editor.getJSON().content[0]?.content ?? [];
        expect(
          nodes.find((node) => node.text === "data/xorders.csv")?.marks,
        ).toEqual([{ type: "code", attrs: { droppedPath: null } }]);
        expect(nodes.find((node) => node.text === "notes.txt")?.marks).toEqual([
          { type: "code", attrs: { droppedPath: secondRecord } },
        ]);
      });
      expect(editor.commands.undo()).toBe(true);
      expect(editor.getText()).toBe("data/orders.csv notes.txt");
      const saved = composerDocumentJson(editor).content?.[0]?.content ?? [];
      expect(
        saved.find((node) => node.text === "data/orders.csv")?.marks,
      ).toEqual([
        { type: "code", attrs: { droppedPath: DROPPED_PATH_RECORD } },
      ]);
      expect(saved.find((node) => node.text === "notes.txt")?.marks).toEqual([
        { type: "code", attrs: { droppedPath: secondRecord } },
      ]);
    } finally {
      editor.destroy();
    }
  });

  it("keeps an edited path's mark until composition ends after another document change", async () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: {
        type: "doc",
        content: [
          ...droppedPathDocument(DROPPED_PATH_RECORD, "data/orders.csv")
            .content,
          {
            type: "paragraph",
            content: [{ type: "text", text: "elsewhere" }],
          },
        ],
      },
    });
    const pathMarks = (document: JsonContent) =>
      document.content?.[0]?.content?.find(
        (node) => node.text === "data/xorders.csv",
      )?.marks;
    try {
      fireEvent.compositionStart(editor.view.dom);
      expect(editor.view.composing).toBe(true);
      editor.view.dispatch(
        editor.state.tr.insertText("x", 6).setMeta("composition", true),
      );
      editor.view.dispatch(
        editor.state.tr.insertText("!", editor.state.doc.content.size - 1),
      );
      expect(pathMarks(editor.getJSON())).toEqual([
        { type: "code", attrs: { droppedPath: DROPPED_PATH_RECORD } },
      ]);
      expect(pathMarks(composerDocumentJson(editor))).toEqual([
        { type: "code" },
      ]);

      fireEvent.compositionEnd(editor.view.dom);
      await waitFor(() => {
        expect(pathMarks(editor.getJSON())).toEqual([
          { type: "code", attrs: { droppedPath: null } },
        ]);
      });
    } finally {
      editor.destroy();
    }
  });

  it("saves hand-typed inline code with no attributes", () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "data/orders.csv",
                marks: [{ type: "code" }],
              },
            ],
          },
        ],
      },
    });
    try {
      expect(
        composerDocumentJson(editor).content?.[0]?.content?.[0]?.marks,
      ).toEqual([{ type: "code" }]);
    } finally {
      editor.destroy();
    }
  });

  it("clears dropped-path facts when the path joins adjacent inline code", () => {
    const editor = new Editor({
      extensions: [StarterKit, DroppedPathExtension],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "existing", marks: [{ type: "code" }] },
              {
                type: "text",
                text: "data/orders.csv",
                marks: [
                  {
                    type: "code",
                    attrs: { droppedPath: DROPPED_PATH_RECORD },
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    try {
      editor.commands.setContent(editor.getJSON());
      expect(
        composerDocumentJson(editor).content?.[0]?.content?.map(
          (node) => node.marks,
        ),
      ).toEqual([[{ type: "code" }]]);
    } finally {
      editor.destroy();
    }
  });
});

async function mountedHandle(
  onAuthoredDocumentChange: (() => void) | undefined,
): Promise<{
  readonly current: ComposerPromptEditorHandle | null;
}> {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  render(
    <Harness
      handleRef={handleRef}
      onAuthoredDocumentChange={onAuthoredDocumentChange}
    />,
  );
  await waitFor(() => {
    expect(handleRef.current?.isReady()).toBe(true);
  });
  return handleRef;
}

function Harness({
  handleRef,
  onAuthoredDocumentChange,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly onAuthoredDocumentChange: (() => void) | undefined;
}) {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const setHandle = (instance: ComposerPromptEditorHandle | null): void => {
    handleRef.current = instance;
  };
  return (
    <ComposerPromptEditor
      ref={setHandle}
      initialContent={emptyContent()}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder="test"
      editorClassName={undefined}
      isActive={false}
      disabled={false}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={() => undefined}
      onAuthoredDocumentChange={onAuthoredDocumentChange}
      onSelectionChange={() => undefined}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={null}
    />
  );
}

function emptyContent(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

function paragraphText(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function composerText(handle: ComposerPromptEditorHandle | null): string {
  const content = handle?.getJSON();
  return (content?.content ?? [])
    .flatMap((paragraph) => paragraph.content ?? [])
    .map((node) => node.text ?? "")
    .join("");
}

interface PathSpanRun {
  readonly text: string;
  readonly code: boolean;
}

function pathSpanRuns(
  handle: ComposerPromptEditorHandle | null,
): PathSpanRun[] {
  const content = handle?.getJSON();
  const paragraph = content?.content?.[0];
  return (paragraph?.content ?? []).flatMap((node) => {
    if (node.type !== "text") return [];
    const marks = node.marks ?? [];
    return [
      {
        text: node.text ?? "",
        code: marks.some((mark) => mark.type === "code"),
      },
    ];
  });
}
