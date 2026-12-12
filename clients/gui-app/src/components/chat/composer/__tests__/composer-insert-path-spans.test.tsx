import { useState } from "react";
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
      handleRef.current?.beginPathInsertion()?.(["src/app.ts"]);
    });

    expect(pathSpanRuns(handleRef.current)).toEqual([
      { text: "src/app.ts", code: true },
      { text: " ", code: false },
    ]);
    const codeEl = screen.getByText("src/app.ts");
    expect(codeEl.tagName).toBe("CODE");
  });

  it("inserts multiple paths as separate code spans joined by plain spaces", async () => {
    const handleRef = await mountedHandle(undefined);

    act(() => {
      handleRef.current?.beginPathInsertion()?.(["a.ts", "nested/b.ts"]);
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
      handleRef.current?.beginPathInsertion()?.(["src/app.ts"]);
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
      handleRef.current?.beginPathInsertion()?.(["a.ts", "b.ts"]);
    });
    expect(handleRef.current?.isEmpty()).toBe(false);

    const editorDom = screen.getByTestId("composer-editor");
    fireEvent.keyDown(editorDom, { key: "z", code: "KeyZ", ctrlKey: true });

    // A single undo fully reverts the insertion - proof it was dispatched as
    // one ProseMirror transaction (one chain().insertContent(...).unsetMark(
    // "code").run() call), not one transaction per span.
    expect(handleRef.current?.getJSON()).toEqual(before);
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
