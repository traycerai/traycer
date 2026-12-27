import { fireEvent } from "@testing-library/react";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Editor, type JSONContent } from "@tiptap/core";
import { expect, onTestFinished } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { buildArtifactExtensions } from "../../extensions/build-artifact-extensions";

export function page(epicId: string | null) {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const editor = new Editor({
    extensions: buildArtifactExtensions({
      epicId,
      doc,
      fragment: doc.getXmlFragment("default"),
      awareness,
      user: { name: "Reader", color: "#123456" },
      onCommentShortcut: null,
      placeholderText: "Write",
      titlePlaceholderText: "Title",
    }),
  });
  onTestFinished(() => {
    editor.destroy();
    awareness.destroy();
    doc.destroy();
  });
  return editor;
}

export function clipboard() {
  const data = new Map<string, string>();
  const clipboardData = {
    files: [],
    items: [],
    get types() {
      return [...data.keys()];
    },
    clearData: () => data.clear(),
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => data.set(type, value),
  };
  return {
    data: clipboardData,
    send(editor: Editor, type: "copy" | "paste" | "cut") {
      expect(fireEvent[type](editor.view.dom, { clipboardData })).toBe(false);
    },
  };
}

export function composer() {
  const chat = new Editor({
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "",
      onSubmit: { current: () => undefined },
      slashProviderId: null,
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
  });
  onTestFinished(() => chat.destroy());
  return chat;
}

export function table(content: JSONContent[]) {
  return {
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableCell", content }],
          },
        ],
      },
    ],
  };
}
