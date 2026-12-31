/**
 * Something dropped into a message box the person had not focused is an edit
 * to that box, so the box takes the focus before the edit lands, in the same
 * task. Tiptap's own focus waits a frame; until it arrives the focused chat is
 * still the previous one, and a restored chat that takes only its own edits
 * refuses this one.
 */
import { useState, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { MentionAttachment } from "@/lib/composer/types";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";

afterEach(() => {
  cleanup();
});

const MENTION: MentionAttachment = {
  kind: "mention",
  contextType: "chat",
  path: "chat:epic-1/chat-1",
  pathKind: null,
  relPath: null,
  absolutePath: null,
  workspacePath: null,
  label: "Release helper",
  description: "A task",
  epicId: "epic-1",
  artifactId: null,
  artifactType: null,
  chatId: "chat-1",
  terminalAgentId: null,
  terminalId: null,
  botId: null,
  botTrunkChatId: null,
  status: null,
};

function Harness({
  handleRef,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const setHandle = (handle: ComposerPromptEditorHandle | null): void => {
    handleRef.current = handle;
  };
  return (
    <>
      <input aria-label="elsewhere" />
      <ComposerPromptEditor
        ref={setHandle}
        initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
        initialSelection={null}
        pickerStore={pickerStore}
        placeholder="Message"
        editorClassName={undefined}
        isActive={false}
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={() => undefined}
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
    </>
  );
}

/** A box that is ready and not focused, with the focus held by another control. */
async function unfocusedEditor(): Promise<ComposerPromptEditorHandle> {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  render(<Harness handleRef={handleRef} />);
  await waitFor(() => {
    expect(handleRef.current?.isReady()).toBe(true);
  });
  screen.getByLabelText("elsewhere").focus();
  expect(focusIsInEditor()).toBe(false);
  if (handleRef.current === null) throw new Error("no editor handle");
  return handleRef.current;
}

function focusIsInEditor(): boolean {
  return (
    (document.activeElement?.closest("[data-composer-editor]") ?? null) !== null
  );
}

describe("an edit dropped into a box that was not focused", () => {
  it("commits pending paths after an attachment was taken off meanwhile", async () => {
    const handle = await unfocusedEditor();
    const quote: JsonContent = {
      type: "blockquote",
      content: [paragraph("PR acme/garden#1"), paragraph("Fix this")],
    };
    act(() =>
      handle.setContent(
        { type: "doc", content: [quote, paragraph("typed")] },
        null,
      ),
    );
    const commit = handle.beginPathInsertion();
    if (commit === null) throw new Error("Expected a path insertion commit");

    act(() =>
      handle.changeAttachments({ type: "doc", content: [paragraph("typed")] }),
    );
    let committed: boolean | null = null;
    act(() => {
      committed = commit([{ text: "src/path.ts", droppedPath: null }]);
    });

    expect(committed).toBe(true);
    const words = JSON.stringify(handle.getJSON());
    expect(words).toContain("src/path.ts");
    expect(words).not.toContain("Fix this");
  });

  it("commits pending paths where they were dropped after a removal is undone", async () => {
    const handle = await unfocusedEditor();
    const image: JsonContent = {
      type: "imageAttachment",
      attrs: { id: "one", fileName: "a.png", b64content: "aW1n" },
    };
    const quotes = ["Fix this", "Name that"].map((said) => ({
      type: "blockquote",
      content: [paragraph("PR acme/garden#1"), paragraph(said)],
    }));
    const text = (value: string): JsonContent => ({
      type: "text",
      text: value,
    });
    const last = paragraph("efgh");
    act(() =>
      handle.setContent(
        {
          type: "doc",
          content: [
            ...quotes,
            { type: "paragraph", content: [text("a"), image, text("bcd")] },
            last,
          ],
        },
        null,
      ),
    );
    const before = handle.getJSON();
    const quotesEnd = quotes.reduce(
      (size, { content }) =>
        size + 2 + content.reduce((sum, line) => sum + 2 + lengthOf(line), 0),
      0,
    );
    act(() =>
      handle.setContent(before, { from: quotesEnd + 4, to: quotesEnd + 4 }),
    );
    const commit = handle.beginPathInsertion();
    if (commit === null) throw new Error("Expected a path insertion commit");

    act(() =>
      handle.changeAttachments({
        type: "doc",
        content: [paragraph("abcd"), last],
      }),
    );
    act(() => handle.changeAttachments(before));
    expect(handle.getJSON()).toEqual(before);
    act(() => {
      commit([{ text: "src/path.ts", droppedPath: null }]);
    });

    const blocks = handle.getJSON().content ?? [];
    expect(blocks.map(wordsOf)).toEqual([
      "PR acme/garden#1Fix this",
      "PR acme/garden#1Name that",
      expect.stringMatching(/^ab\s*src\/path\.ts\s*cd$/),
      "efgh",
    ]);
  });

  it("takes the last quote off a draft whose picture stands outside a paragraph", async () => {
    const handle = await unfocusedEditor();
    const quote: JsonContent = {
      type: "blockquote",
      content: [paragraph("PR acme/garden#1"), paragraph("Fix this")],
    };
    const crop: JsonContent = {
      type: "imageAttachment",
      attrs: { id: "crop", fileName: "a.png", b64content: "aW1n" },
    };
    const queued = [paragraph("typed"), crop];
    act(() =>
      handle.setContent({ type: "doc", content: [quote, ...queued] }, null),
    );
    const without = (handle.getJSON().content ?? []).slice(1);

    act(() => handle.changeAttachments({ type: "doc", content: queued }));
    expect(handle.getJSON().content).toEqual(without);

    act(() => handle.changeAttachments({ type: "doc", content: [] }));
    expect(handle.getJSON().content).toEqual([{ type: "paragraph" }]);
  });

  it("does not commit pending paths into a replacement draft", async () => {
    const handle = await unfocusedEditor();
    const commit = handle.beginPathInsertion();
    if (commit === null) throw new Error("Expected a path insertion commit");
    const replacement: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "replacement" }] },
      ],
    };
    act(() => handle.setContent(replacement, null));

    let committed: boolean | null = null;
    act(() => {
      committed = commit([{ text: "old/path.ts", droppedPath: null }]);
    });

    expect(committed).toBe(false);
    expect(handle.getJSON()).toEqual(replacement);
  });

  it("has the box focused as soon as a mention is inserted, before any frame", async () => {
    const handle = await unfocusedEditor();

    let focusedDuringCall = false;
    act(() => {
      handle.insertMentionAttachment(MENTION, "caret");
      focusedDuringCall = focusIsInEditor();
    });

    expect(focusedDuringCall).toBe(true);
  });

  it("has the box focused as soon as a path is inserted, before any frame", async () => {
    const handle = await unfocusedEditor();

    let focusedDuringCall = false;
    act(() => {
      handle.beginPathInsertion()?.([
        { text: "src/app.ts", droppedPath: null },
      ]);
      focusedDuringCall = focusIsInEditor();
    });

    expect(focusedDuringCall).toBe(true);
  });

  it("has the box focused as soon as an image is inserted at the caret, before any frame", async () => {
    const handle = await unfocusedEditor();

    let focusedDuringCall = false;
    act(() => {
      handle.insertImageAttachments(
        [
          {
            id: "image-1",
            fileName: "a.png",
            mimeType: "image/png",
            size: 4,
            byHashEligible: true,
            b64content: "AAAA",
          },
        ],
        "caret",
      );
      focusedDuringCall = focusIsInEditor();
    });

    expect(focusedDuringCall).toBe(true);
  });
});

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function wordsOf(node: JsonContent): string {
  return node.text ?? (node.content ?? []).map(wordsOf).join("");
}

function lengthOf(node: JsonContent): number {
  return wordsOf(node).length;
}
