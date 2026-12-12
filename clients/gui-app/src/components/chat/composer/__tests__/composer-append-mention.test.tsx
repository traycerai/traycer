import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { chatMention } from "./chat-mention-fixture";
import { ComposerDraftEditorHarness } from "./composer-draft-test-support";
import { editorOf } from "./composer-editor-dom-support";

const ADDRESS = { epicId: "epic-1", chatId: "append-mention" };

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function docOf(...blocks: JsonContent[]): JsonContent {
  return { type: "doc", content: blocks };
}

function paragraph(...inline: JsonContent[]): JsonContent {
  return { type: "paragraph", content: inline };
}

/** A real message box holding `content`, ready, and its handle. */
async function boxHolding(content: JsonContent) {
  useComposerDraftStore.getState().replaceDraft(ADDRESS, content, null);
  const editorRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  render(
    <ComposerDraftEditorHarness
      chatId={ADDRESS.chatId}
      epicId={ADDRESS.epicId}
      hostId="host-1"
      editorRef={editorRef}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={null}
    />,
  );
  await vi.waitFor(() => {
    expect(editorRef.current?.isReady()).toBe(true);
  });
  const input = document.querySelector<HTMLElement>("[data-composer-editor]");
  if (input === null || editorRef.current === null) {
    throw new Error("no message box is drawn");
  }
  const handle = editorRef.current;
  const tiptap = editorOf(input);
  return {
    tiptap,
    append: (chatId: string): boolean => {
      let appended = false;
      act(() => {
        appended = handle.insertMentionAttachment(chatMention(chatId), "end");
      });
      return appended;
    },
  };
}

/** The inline shape of paragraph `index`: `"…"` for text, `[chat]` for a chip, `\n` a line break. */
function shapeOf(tiptap: Editor, index: number): string {
  const shape: string[] = [];
  tiptap.state.doc.child(index).forEach((node) => {
    if (node.isText) shape.push(JSON.stringify(node.text));
    else if (node.type.name === "mention") {
      shape.push(`[${String(node.attrs.chatId)}]`);
    } else shape.push("\\n");
  });
  return shape.join(" ");
}

afterEach(() => {
  cleanup();
  useComposerDraftStore.setState({ drafts: {} });
});

describe("a chip added at the end of a message box", () => {
  it("starts the line in an empty box, with a space after it and the caret there", async () => {
    const { tiptap, append } = await boxHolding(docOf(paragraph()));

    expect(append("worker-1")).toBe(true);

    expect(shapeOf(tiptap, 0)).toBe('[worker-1] " "');
    expect(tiptap.state.selection.from).toBe(tiptap.state.doc.content.size - 1);
  });

  it("keeps a space between the last word and the chip", async () => {
    const { tiptap, append } = await boxHolding(
      docOf(paragraph(text("Please look at"))),
    );

    append("worker-1");

    expect(shapeOf(tiptap, 0)).toBe('"Please look at " [worker-1] " "');
  });

  it("adds no second space after one, or after a line break", async () => {
    const afterSpace = await boxHolding(docOf(paragraph(text("look at "))));
    afterSpace.append("worker-1");
    expect(shapeOf(afterSpace.tiptap, 0)).toBe('"look at " [worker-1] " "');
    cleanup();

    const afterBreak = await boxHolding(
      docOf(paragraph(text("look"), { type: "hardBreak" })),
    );
    afterBreak.append("worker-1");
    expect(shapeOf(afterBreak.tiptap, 0)).toBe('"look" \\n [worker-1] " "');
  });

  it("goes in a new paragraph after a quote", async () => {
    const { tiptap, append } = await boxHolding(
      docOf({ type: "blockquote", content: [paragraph(text("quoted"))] }),
    );

    append("worker-1");

    expect(tiptap.state.doc.childCount).toBe(2);
    expect(tiptap.state.doc.child(0).type.name).toBe("blockquote");
    expect(shapeOf(tiptap, 1)).toBe('[worker-1] " "');
  });

  it("is not added a second time, and says so", async () => {
    const { tiptap, append } = await boxHolding(docOf(paragraph()));
    append("worker-1");
    const once = tiptap.getJSON();

    expect(append("worker-1")).toBe(false);

    expect(tiptap.getJSON()).toEqual(once);
  });

  it("is added after a different chat's chip", async () => {
    const { tiptap, append } = await boxHolding(docOf(paragraph()));
    append("worker-1");

    expect(append("worker-2")).toBe(true);

    expect(shapeOf(tiptap, 0)).toBe('[worker-1] " " [worker-2] " "');
  });

  it("moves no focus: another field keeps it, and an unfocused box stays unfocused", async () => {
    const other = document.createElement("input");
    document.body.append(other);
    const { tiptap, append } = await boxHolding(docOf(paragraph()));
    other.focus();

    append("worker-1");

    expect(document.activeElement).toBe(other);
    expect(tiptap.isFocused).toBe(false);
    other.remove();
  });
});
