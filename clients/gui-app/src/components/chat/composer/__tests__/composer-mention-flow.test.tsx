import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";

import type { FileMentionAttachment } from "@/lib/composer/types";

import { buildComposerExtensions } from "../editor/editor-config";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../picker/composer-picker-store";

const FAKE_ICON: ReactElement = { type: "span", props: {}, key: null };

const editors: Editor[] = [];

function makeFixture(): {
  editor: Editor;
  pickerStore: ComposerPickerStore;
  submitCalls: { count: number };
} {
  const pickerStore = createComposerPickerStore();
  const submitCalls = { count: 0 };
  const submitHolder = {
    current: () => {
      submitCalls.count += 1;
    },
  };
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore,
      getPlaceholder: () => "test",
      onSubmit: submitHolder,
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return { editor, pickerStore, submitCalls };
}

afterEach(() => {
  vi.useRealTimers();
  editors.splice(0).forEach((editor) => editor.destroy());
});

function fileMention(path: string): FileMentionAttachment {
  return {
    kind: "mention",
    contextType: "file",
    path,
    pathKind: "file",
    relPath: path,
    absolutePath: `/abs/${path}`,
    workspacePath: "/abs",
    hostId: null,
    hostName: null,
    label: path,
    description: "",
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function pressKey(editor: Editor, key: string): void {
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

describe("composer mention flow", () => {
  it("opens no menu for @ while the box takes text only, and opens it for the next @ once it takes more", async () => {
    vi.useFakeTimers();
    const { editor, pickerStore } = makeFixture();
    pickerStore.getState().setTextOnly(true);

    editor.commands.insertContent("@");
    await vi.advanceTimersByTimeAsync(0);

    expect(pickerStore.getState().open).toBe(false);
    expect(editor.getText()).toBe("@");

    pickerStore.getState().setTextOnly(false);
    editor.commands.insertContent(" @");
    await vi.advanceTimersByTimeAsync(0);

    expect(pickerStore.getState().open).toBe(true);
    expect(pickerStore.getState().kind).toBe("mention");
  });

  it("opens picker when user types @ and tracks query updates", async () => {
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@");
    await flush();
    expect(pickerStore.getState().open).toBe(true);
    expect(pickerStore.getState().kind).toBe("mention");
    expect(pickerStore.getState().query).toBe("");
    editor.commands.insertContent("src");
    await flush();
    expect(pickerStore.getState().query).toBe("src");
    // Plain text in document - chip not yet inserted.
    const docText = editor.state.doc.textContent;
    expect(docText).toBe("@src");
    let mentionNodeCount = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "mention") mentionNodeCount += 1;
    });
    expect(mentionNodeCount).toBe(0);
  });

  it("keeps spaces in the mention query until Escape returns to prompt typing", async () => {
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@release notes");
    await flush();

    expect(pickerStore.getState().open).toBe(true);
    expect(pickerStore.getState().query).toBe("release notes");

    pressKey(editor, "Escape");
    await flush();

    expect(pickerStore.getState().open).toBe(false);
    editor.commands.insertContent(" are ready");
    await flush();

    expect(pickerStore.getState().open).toBe(false);
    expect(editor.state.doc.textContent).toBe("@release notes are ready");
  });

  it("commits a mention atom + trailing space and continues typing outside the chip", async () => {
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@sr");
    await flush();
    const range = pickerStore.getState().range;
    expect(range).not.toBeNull();
    if (range === null) return;

    const commit = pickerStore.getState().commit;
    expect(commit).not.toBeNull();
    if (commit === null) return;

    commit({
      id: "mention-1",
      kind: "mention",
      entry: {
        id: "mention-1",
        labelPrefix: null,
        label: "src/foo.ts",
        detail: "",
        description: "",
        searchText: null,
        disabledReason: null,
        icon: FAKE_ICON,
        action: { kind: "complete", mention: fileMention("src/foo.ts") },
        updatedAt: null,
        archived: false,
        dormant: false,
        preview: null,
      },
    });

    let mentionPath: unknown = null;
    let mentionFound = false;
    editor.state.doc.descendants((node) => {
      if (node.type.name !== "mention") return true;
      mentionFound = true;
      mentionPath = node.attrs.path;
      return false;
    });
    expect(mentionFound).toBe(true);
    expect(mentionPath).toBe("src/foo.ts");

    editor.commands.insertContent(" tail");
    const finalText = editor.state.doc.textContent;
    expect(finalText).toMatch(/\stail$/);

    const lastNode = editor.state.doc.lastChild?.lastChild;
    expect(lastNode?.type.name).toBe("text");
  });

  it("registers mention node as an atomic, inline schema entry", async () => {
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@s");
    await flush();
    const commit = pickerStore.getState().commit;
    if (commit === null) throw new Error("commit missing");
    commit({
      id: "mention-1",
      kind: "mention",
      entry: {
        id: "mention-1",
        labelPrefix: null,
        label: "src/foo.ts",
        detail: "",
        description: "",
        searchText: null,
        disabledReason: null,
        icon: FAKE_ICON,
        action: { kind: "complete", mention: fileMention("src/foo.ts") },
        updatedAt: null,
        archived: false,
        dormant: false,
        preview: null,
      },
    });

    const mentionType = editor.schema.nodes.mention;
    expect(mentionType.isAtom).toBe(true);
    expect(mentionType.isInline).toBe(true);
    // Not selectable on its own, like the other chips, so an arrow key passes
    // it in one press instead of selecting it for the next key to replace.
    expect(mentionType.spec.selectable).toBe(false);
  });

  it("commit after typing query replaces the entire @query span (no leftover text)", async () => {
    // Regression: the suggestion plugin builds a fresh `props` per
    // view.update with `command` bound to the *current* state.range.
    // Capturing onStart's props leaves the typed query in the doc
    // because the bound range covers only the trigger char.
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@pla");
    await flush();
    expect(pickerStore.getState().query).toBe("pla");

    const commit = pickerStore.getState().commit;
    if (commit === null) throw new Error("commit missing");
    commit({
      id: "mention-1",
      kind: "mention",
      entry: {
        id: "mention-1",
        labelPrefix: null,
        label: "platform.ts",
        detail: "",
        description: "",
        searchText: null,
        disabledReason: null,
        icon: FAKE_ICON,
        action: { kind: "complete", mention: fileMention("platform.ts") },
        updatedAt: null,
        archived: false,
        dormant: false,
        preview: null,
      },
    });

    const text = editor.state.doc.textContent;
    expect(text).not.toContain("pla");
    expect(text.trim()).toBe("");
    let mentionPath: unknown = null;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "mention") mentionPath = node.attrs.path;
    });
    expect(mentionPath).toBe("platform.ts");
  });

  it("close() resets picker state and items", async () => {
    const { editor, pickerStore } = makeFixture();
    editor.commands.insertContent("@xy");
    await flush();
    expect(pickerStore.getState().open).toBe(true);
    // The suggestion plugin owns this session, so publish under its id the way
    // the item hook does rather than inventing one the store would reject.
    const { sessionId } = pickerStore.getState();
    if (sessionId === null) throw new Error("expected an open picker session");
    pickerStore.getState().setItems({
      sessionId,
      kind: "mention",
      query: "xy",
      slashScope: null,
      step: pickerStore.getState().step,
      items: [],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });
    pickerStore.getState().close();
    expect(pickerStore.getState().open).toBe(false);
    expect(pickerStore.getState().items).toEqual([]);
    expect(pickerStore.getState().query).toBe("");
  });
});
