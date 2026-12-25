/**
 * Editor-boundary contract.
 *
 * `ComposerPromptEditor` splits Tiptap's document-change `update` event from
 * selection-only `selectionUpdate`. Selection must never call `getJSON()`
 * (documents can carry multi-megabyte inline images).
 */
import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { editorOf } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { fileNodeAttrs } from "@/lib/composer/__tests__/file-attachment-fixtures";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";

afterEach(() => {
  cleanup();
});

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function emptyDoc(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

function orderedListDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: { start: 1 },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text }],
              },
            ],
          },
        ],
      },
    ],
  };
}

interface HarnessProps {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly onDocumentChange: (
    content: JsonContent,
    selection: { from: number; to: number },
  ) => void;
  readonly onSelectionChange: (
    selection: { from: number; to: number },
    documentChanged: boolean,
  ) => void;
  readonly initialContent: JsonContent;
  readonly initialSelection: { from: number; to: number } | null;
  readonly onEditorReady: (() => void) | null;
  readonly onAuthoredDocumentChange?: (() => void) | undefined;
}

function Harness(props: HarnessProps) {
  const {
    handleRef,
    onDocumentChange,
    onSelectionChange,
    initialContent,
    initialSelection,
    onEditorReady,
  } = props;
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={(instance) => {
        handleRef.current = instance;
      }}
      initialContent={initialContent}
      initialSelection={initialSelection}
      pickerStore={pickerStore}
      placeholder="revision-contract"
      editorClassName={undefined}
      isActive={false}
      disabled={false}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={onDocumentChange}
      onAuthoredDocumentChange={props.onAuthoredDocumentChange}
      onSelectionChange={onSelectionChange}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={onEditorReady}
    />
  );
}

async function flushEditor(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mountedInput(container: HTMLElement): HTMLElement {
  const input = container.querySelector<HTMLElement>("[contenteditable]");
  if (input === null) throw new Error("editor view missing");
  return input;
}

describe("ComposerPromptEditor document vs selection contract", () => {
  it("keeps one incarnation for the Tiptap editor and changes it on remount", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const initialContent = emptyDoc();

    const mounted = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={initialContent}
        initialSelection={null}
      />,
    );
    await flushEditor();

    const firstHandle = handleRef.current;
    if (firstHandle === null) throw new Error("editor handle missing");
    const firstIncarnation = firstHandle.getEditorIncarnation();
    expect(firstIncarnation).not.toBeNull();

    // This suite runs through the same React Compiler preset as production.
    // A render may replace the imperative facade, but not the Tiptap Editor.
    mounted.rerender(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={textDoc("new prop, same mounted editor")}
        initialSelection={null}
      />,
    );
    await flushEditor();

    const rerenderedHandle = handleRef.current;
    if (rerenderedHandle === null) throw new Error("editor handle missing");
    expect(rerenderedHandle).not.toBe(firstHandle);
    expect(rerenderedHandle.getEditorIncarnation()).toBe(firstIncarnation);

    mounted.unmount();
    render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={initialContent}
        initialSelection={null}
      />,
    );
    await flushEditor();

    const remountedHandle = handleRef.current;
    if (remountedHandle === null) throw new Error("editor handle missing");
    expect(remountedHandle.getEditorIncarnation()).not.toBe(firstIncarnation);
  });

  it("fires onDocumentChange for a real document mutation", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };

    render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={emptyDoc()}
        initialSelection={null}
      />,
    );
    await flushEditor();

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");

    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    act(() => {
      handle.insertDictatedText("typed");
    });

    expect(onDocumentChange).toHaveBeenCalled();
    const lastCall = onDocumentChange.mock.calls.at(-1);
    expect(lastCall).toBeDefined();
    if (lastCall === undefined)
      throw new Error("expected document-change call");
    const content = lastCall[0] as JsonContent;
    expect(JSON.stringify(content)).toContain("typed");
  });

  it("fires only onSelectionChange for a pure caret move (no getJSON)", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const initial = textDoc("hello world");

    const { container } = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={initial}
        initialSelection={{ from: 1, to: 1 }}
      />,
    );
    await flushEditor();

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");

    // Baseline after mount / initial selection apply.
    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    const getJSONSpy = vi.spyOn(Editor.prototype, "getJSON");
    const getJSONBefore = getJSONSpy.mock.calls.length;

    const editor = editorOf(mountedInput(container));
    for (let i = 0; i < 10; i += 1) {
      const from = 1 + (i % 5);
      act(() => {
        editor.commands.setTextSelection(from);
      });
    }

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).toHaveBeenCalled();
    // Selection-only path must never serialize the document.
    expect(getJSONSpy.mock.calls.length).toBe(getJSONBefore);

    getJSONSpy.mockRestore();
  });

  it("reports a typed change's caret as documentChanged, with the same caret on onDocumentChange, and a caret move alone as not", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const { container } = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={emptyDoc()}
        initialSelection={null}
      />,
    );
    await flushEditor();
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    act(() => {
      handle.insertDictatedText("typed");
    });

    const { from, to } = editorOf(mountedInput(container)).state.selection;
    const caret = { from, to };
    expect(onSelectionChange.mock.calls).toEqual([[caret, true]]);
    expect(onDocumentChange.mock.calls).toEqual([[handle.getJSON(), caret]]);
    expect(JSON.stringify(handle.getJSON())).toContain("typed");

    onDocumentChange.mockClear();
    onSelectionChange.mockClear();
    act(() => {
      editorOf(mountedInput(container)).commands.setTextSelection(2);
    });

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange.mock.calls).toEqual([[{ from: 2, to: 2 }, false]]);
  });

  it("syncContent announces a computed caret without echoing projected content or a supplied selection", async () => {
    // A genuinely different document must exercise the projection guard.
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };

    render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={textDoc("original")}
        initialSelection={{ from: 1, to: 1 }}
      />,
    );
    await flushEditor();

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");

    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    act(() => {
      handle.syncContent(textDoc("replaced entirely"), { from: 2, to: 2 });
    });

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    const serialized = JSON.stringify(handle.getJSON());
    expect(serialized).toContain("replaced entirely");
    expect(serialized).not.toContain("original");

    act(() => {
      handle.syncContent(textDoc("new end"), null);
    });

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange.mock.calls).toEqual([[{ from: 8, to: 8 }, false]]);
  });

  it("projects a changed host body without focus, callbacks, or an undo step", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const ready = Promise.withResolvers<void>();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const view = render(
      <Harness
        onEditorReady={ready.resolve}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={emptyDoc()}
        initialSelection={null}
      />,
    );
    await act(async () => ready.promise);
    const handle = handleRef.current;
    const dom = mountedInput(view.container);
    if (handle === null) throw new Error("editor handle or view missing");
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    const generation = handle.draftGeneration();

    act(() => {
      expect(
        handle.projectHostDraft(
          textDoc("accepted host body"),
          { from: 2, to: 2 },
          true,
          {
            resetHistory: false,
            applySelection: true,
            applySelectionIfEquivalent: true,
          },
        ),
      ).toBe(true);
    });
    const activeAfterProjection = document.activeElement;
    button.remove();

    expect(activeAfterProjection).toBe(button);
    expect(handle.draftGeneration()).toBe(generation + 1);
    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(JSON.stringify(handle.getJSON())).toContain("accepted host body");
    act(() => {
      editorOf(dom).commands.undo();
    });
    expect(JSON.stringify(handle.getJSON())).toContain("accepted host body");
    button.remove();
  });

  it("projects a host selection without changing content generations", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const ready = Promise.withResolvers<void>();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const view = render(
      <Harness
        onEditorReady={ready.resolve}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={textDoc("same host body")}
        initialSelection={{ from: 1, to: 1 }}
      />,
    );
    await act(async () => ready.promise);
    const handle = handleRef.current;
    const dom = mountedInput(view.container);
    if (handle === null) throw new Error("editor handle or view missing");
    const generation = handle.draftGeneration();
    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    act(() => {
      expect(
        handle.projectHostDraft(
          textDoc("same host body"),
          { from: 4, to: 4 },
          false,
          {
            resetHistory: false,
            applySelection: true,
            applySelectionIfEquivalent: true,
          },
        ),
      ).toBe(true);
    });

    expect(handle.draftGeneration()).toBe(generation);
    expect(editorOf(dom).state.selection.from).toBe(4);
    expect(editorOf(dom).state.selection.to).toBe(4);
    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("preserves a backward selection when resetting history for the same host body", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const ready = Promise.withResolvers<void>();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const content = textDoc("same host body");
    const view = render(
      <Harness
        onEditorReady={ready.resolve}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={content}
        initialSelection={null}
      />,
    );
    await act(async () => ready.promise);
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const editor = editorOf(mountedInput(view.container));
    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, 7, 3),
        ),
      );
    });
    onDocumentChange.mockClear();
    onSelectionChange.mockClear();
    const generation = handle.draftGeneration();

    act(() => {
      expect(
        handle.projectHostDraft(content, { from: 3, to: 7 }, false, {
          resetHistory: true,
          applySelection: true,
          applySelectionIfEquivalent: true,
        }),
      ).toBe(true);
    });

    expect(editor.state.selection.anchor).toBe(7);
    expect(editor.state.selection.head).toBe(3);
    expect(handle.draftGeneration()).toBe(generation + 1);
    expect(handle.getJSON()).toEqual(content);
    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("retains the caret for a history-only reset but applies an accepted null selection", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const ready = Promise.withResolvers<void>();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const content = textDoc("same host body");
    const view = render(
      <Harness
        onEditorReady={ready.resolve}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={content}
        initialSelection={{ from: 1, to: 1 }}
      />,
    );
    await act(async () => ready.promise);
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const editor = editorOf(mountedInput(view.container));
    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    act(() => {
      expect(
        handle.projectHostDraft(content, null, false, {
          resetHistory: true,
          applySelection: false,
          applySelectionIfEquivalent: false,
        }),
      ).toBe(true);
    });
    expect(editor.state.selection.from).toBe(1);
    expect(editor.state.selection.to).toBe(1);

    act(() => {
      expect(
        handle.projectHostDraft(content, null, false, {
          resetHistory: true,
          applySelection: true,
          applySelectionIfEquivalent: true,
        }),
      ).toBe(true);
    });
    expect(editor.state.selection.from).toBe(
      Selection.atEnd(editor.state.doc).from,
    );
    expect(editor.state.selection.empty).toBe(true);
    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("does not write a trailing paragraph when the first host projection moves a list caret", () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const onAuthoredDocumentChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const initialContent = orderedListDoc("list body");
    const view = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        onAuthoredDocumentChange={onAuthoredDocumentChange}
        initialContent={initialContent}
        initialSelection={null}
      />,
    );
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const dom = mountedInput(view.container);
    const generation = handle.draftGeneration();
    const beforeProjection = handle.getJSON();
    expect(beforeProjection.content?.at(-1)?.type).toBe("orderedList");
    expect(onDocumentChange).not.toHaveBeenCalled();

    act(() => {
      expect(
        handle.projectHostDraft(initialContent, { from: 4, to: 4 }, false, {
          resetHistory: false,
          applySelection: true,
          applySelectionIfEquivalent: true,
        }),
      ).toBe(true);
    });

    expect.soft(handle.getJSON()).toEqual(beforeProjection);
    expect(editorOf(dom).state.selection.from).toBe(4);
    expect(editorOf(dom).state.selection.to).toBe(4);
    expect.soft(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onAuthoredDocumentChange).not.toHaveBeenCalled();
    expect(handle.draftGeneration()).toBe(generation);
    expect(view.container.querySelector("ol li p")?.textContent).toBe(
      "list body",
    );
  });

  it("keeps a changed host list projection silent through an ordinary caret move", async () => {
    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const initialContent = orderedListDoc("initial list body");
    const view = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={initialContent}
        initialSelection={null}
      />,
    );
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const dom = mountedInput(view.container);
    const changedList = orderedListDoc("changed host list body");
    const generation = handle.draftGeneration();

    act(() => {
      expect(
        handle.projectHostDraft(changedList, { from: 4, to: 4 }, true, {
          resetHistory: false,
          applySelection: true,
          applySelectionIfEquivalent: true,
        }),
      ).toBe(true);
    });
    const projectedContent = handle.getJSON();
    expect(JSON.stringify(projectedContent)).toContain(
      "changed host list body",
    );
    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(handle.draftGeneration()).toBe(generation + 1);

    const editor = editorOf(dom);
    const caretBefore = editor.state.selection.from;
    const button = document.createElement("button");
    view.container.appendChild(button);
    button.focus();
    const focused = Promise.withResolvers<void>();
    editor.once("focus", () => focused.resolve());
    act(() => {
      handle.focus();
      editor.commands.setTextSelection(caretBefore + 1);
    });
    await act(async () => focused.promise);

    expect(editor.state.selection.from).toBe(caretBefore + 1);
    expect.soft(handle.getJSON()).toEqual(projectedContent);
    expect(dom.querySelector("ol li p")?.textContent).toBe(
      "changed host list body",
    );
    expect(onSelectionChange).toHaveBeenCalled();
    expect.soft(onDocumentChange).not.toHaveBeenCalled();
    expect(handle.draftGeneration()).toBe(generation + 1);
  });

  it("resetContent starts a new undo history, so neither undo nor redo brings back what it replaced", async () => {
    const onDocumentChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const view = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={() => undefined}
        initialContent={emptyDoc()}
        initialSelection={null}
      />,
    );
    await flushEditor();
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const dom = view.container.querySelector("[contenteditable]");
    if (dom === null) throw new Error("editor view missing");
    // History groups edits made close together: a minute apart, the typing
    // and the reset are separate undo steps.
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    act(() => {
      handle.insertDictatedText("held before the clear");
    });
    now.mockReturnValue(61_000);
    act(() => {
      handle.resetContent(emptyDoc(), { from: 1, to: 1 });
    });
    onDocumentChange.mockClear();
    act(() => {
      fireEvent.keyDown(dom, { key: "z", ctrlKey: true });
    });
    expect(JSON.stringify(handle.getJSON())).not.toContain("held before");
    act(() => {
      fireEvent.keyDown(dom, { key: "z", ctrlKey: true, shiftKey: true });
    });
    expect(JSON.stringify(handle.getJSON())).not.toContain("held before");
    expect(onDocumentChange).not.toHaveBeenCalled();
  });

  it("does not call getJSON across repeated selection-only moves on large docs", async () => {
    const largeB64 = "A".repeat(2 * 1024 * 1024);
    const largeDoc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-large",
                fileName: "large.png",
                b64content: largeB64,
                hash: null,
                mimeType: "image/png",
                size: largeB64.length,
              },
            },
            { type: "text", text: " caption" },
          ],
        },
      ],
    };

    const onDocumentChange = vi.fn();
    const onSelectionChange = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };

    const { container } = render(
      <Harness
        onEditorReady={null}
        handleRef={handleRef}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        initialContent={largeDoc}
        initialSelection={{ from: 1, to: 1 }}
      />,
    );
    await flushEditor();

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");

    onDocumentChange.mockClear();
    onSelectionChange.mockClear();

    const getJSONSpy = vi.spyOn(Editor.prototype, "getJSON");
    const before = getJSONSpy.mock.calls.length;
    const editor = editorOf(mountedInput(container));

    for (let i = 0; i < 20; i += 1) {
      const from = 1 + (i % 3);
      act(() => {
        editor.commands.setTextSelection(from);
      });
    }

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(onSelectionChange.mock.calls.length).toBeGreaterThan(0);
    expect(getJSONSpy.mock.calls.length).toBe(before);

    getJSONSpy.mockRestore();
  });

  it("reports editor input but never authors a projected or resolved document", async () => {
    const authored = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const ready = Promise.withResolvers<void>();
    const { container } = render(
      <Harness
        handleRef={handleRef}
        initialContent={textDoc("seed")}
        initialSelection={null}
        onAuthoredDocumentChange={authored}
        onDocumentChange={vi.fn()}
        onEditorReady={ready.resolve}
        onSelectionChange={vi.fn()}
      />,
    );
    await ready.promise;
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const input = mountedInput(container);
    const { view } = editorOf(input);
    act(() => {
      handle.focusAtEnd("hold-view");
      handle.setContent(textDoc("hydrated"), { from: 1, to: 1 });
      handle.syncContent(textDoc("projected"), { from: 1, to: 1 });
      handle.resetContent(emptyDoc(), { from: 1, to: 1 });
      handle.setContent(textDoc("discarded"), { from: 1, to: 1 });
      handle.clear();
    });
    expect(handle.isEmpty()).toBe(true);
    expect(authored).not.toHaveBeenCalled();

    act(() => {
      const insert = () => view.state.tr.insertText("typed");
      const handled = view.someProp("handleTextInput", (handler) =>
        handler(view, 1, 1, "typed", insert),
      );
      if (!handled) view.dispatch(insert());
    });
    expect(authored).toHaveBeenCalledTimes(1);
    fireEvent.paste(input, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (kind: string) => (kind === "text/plain" ? " pasted" : ""),
      },
    });
    expect(authored).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    expect(authored).toHaveBeenCalledTimes(3);

    const file = fileNodeAttrs({ uploadState: "pending" });
    act(() => {
      expect(handle.insertFileAttachment(file)).toBe(true);
    });
    expect(authored).toHaveBeenCalledTimes(4);
    act(() => {
      expect(handle.settleFileAttachment(file.id, { kind: "stored" })).toBe(
        true,
      );
    });
    expect(authored).toHaveBeenCalledTimes(4);
  });

  it("reports StarterKit formatting keymap shortcuts as authored edits while ignoring non-mutating keys", async () => {
    const authored = vi.fn();
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const ready = Promise.withResolvers<void>();
    const { container } = render(
      <Harness
        handleRef={handleRef}
        initialContent={textDoc("typed")}
        initialSelection={null}
        onAuthoredDocumentChange={authored}
        onDocumentChange={vi.fn()}
        onEditorReady={ready.resolve}
        onSelectionChange={vi.fn()}
      />,
    );
    await ready.promise;
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");
    const input = mountedInput(container);
    const editor = editorOf(input);

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 6 });
    });
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    expect(authored).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "b", ctrlKey: true });
    expect(authored).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(handle.getJSON())).toContain('"type":"bold"');
  });

  it("mounts a queued prompt whose annotation crop sits at the document root as a valid document", async () => {
    // `appendImageAttachmentAtoms` appends the crop as a direct child of the
    // doc. A queue edit writes that content into the composer's draft, which
    // the next mount of the composer takes as its initial content.
    const queuedPrompt = appendImageAttachmentAtoms(textDoc("look at this"), [
      {
        id: "crop-1",
        fileName: "crop.png",
        mimeType: "image/png",
        size: 4,
        b64content: "AAAA",
        hash: "crop-hash",
      },
    ]);
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const { promise: ready, resolve: markReady } =
      Promise.withResolvers<void>();

    render(
      <Harness
        onEditorReady={markReady}
        handleRef={handleRef}
        onDocumentChange={vi.fn()}
        onSelectionChange={vi.fn()}
        initialContent={queuedPrompt}
        initialSelection={null}
      />,
    );
    await ready;
    const handle = handleRef.current;
    if (handle === null) throw new Error("editor handle missing");

    expect(() => {
      act(() => {
        handle.focusAtEnd("reveal-caret");
      });
    }).not.toThrow();

    const root = handle.getJSON().content;
    expect(root?.map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    const crop = root?.[1]?.content?.[0];
    expect(crop?.type).toBe("imageAttachment");
    expect(crop?.attrs?.hash).toBe("crop-hash");
  });
});
