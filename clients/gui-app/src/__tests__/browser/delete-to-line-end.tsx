import { useState, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { installDeleteToLineEnd } from "@/lib/keybindings/delete-to-line-end";

/**
 * One of each kind of text box the app has, with the real
 * `installDeleteToLineEnd` on the window.
 *
 * A plain textarea (narrow, so a long line wraps), a single-line input, a
 * React-controlled textarea and an input that stops its keys bubbling (as
 * the app's list and canvas fields do), each with its state printed beside it,
 * a TipTap editor, a contenteditable inside an open shadow root (as the diff
 * editor's), and a textarea whose own native keydown listener claims Delete,
 * as CodeMirror, ProseMirror and xterm do for theirs. `browser-tests/delete-to-line-end.spec.ts`
 * presses a real Meta+Delete into each.
 */

interface DeleteToLineEndFixture {
  /** TipTap: replaces the document without touching the undo history. */
  setTiptapContent: (html: string) => void;
  /** TipTap: caret `offset` characters into the first text containing `needle`. */
  focusTiptapIn: (needle: string, offset: number) => void;
  tiptapHtml: () => string;
  tiptapUndo: () => void;
  /** Shadow contenteditable: caret `offset` characters into text node `textIndex`. */
  focusShadowText: (textIndex: number, offset: number) => void;
  shadowHtml: () => string;
}

declare global {
  interface Window {
    __deleteToLineEndFixture?: DeleteToLineEndFixture;
  }
}

const THREE_LINES = "test line 1\ntest line 2\ntest line 3";

function ControlledTextarea(): ReactElement {
  const [value, setValue] = useState(THREE_LINES);
  return (
    <>
      <textarea
        id="controlled"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <output id="controlled-state">{value}</output>
    </>
  );
}

function StoppingInput(): ReactElement {
  const [value, setValue] = useState("hello world again");
  return (
    <>
      <input
        id="stopping"
        type="text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => event.stopPropagation()}
      />
      <output id="stopping-state">{value}</output>
    </>
  );
}

// Exported (though nothing imports it) because `react(only-export-components)`
// requires an export from a file with components, as `chat-scroll-model.tsx`'s
// `Fixture` is.
export function Fixture(): ReactElement {
  return (
    <>
      <textarea id="plain" />
      <input id="single-line" type="text" />
      <ControlledTextarea />
      <StoppingInput />
      <div id="tiptap" />
      <div id="shadow-host" />
      <textarea id="claimed" defaultValue={THREE_LINES} />
    </>
  );
}

const style = document.createElement("style");
style.textContent = `
  body { font: 14px/1.4 sans-serif; margin: 8px; }
  textarea, input, #tiptap .ProseMirror {
    box-sizing: border-box; display: block; width: 160px; margin: 6px 0;
    padding: 2px; border: 1px solid #888; font: 14px/1.4 monospace;
    white-space: pre-wrap;
  }
  textarea { height: 90px; }
  #tiptap .ProseMirror p { margin: 0; }
  output { white-space: pre; }
`;
document.head.append(style);

// Synchronous, so the elements below exist when the page script looks them up.
const root = createRoot(document.getElementById("root") as HTMLElement);
flushSync(() => root.render(<Fixture />));

// Installed as the app's provider installs it.
installDeleteToLineEnd(window);

const claimedField = document.getElementById("claimed") as HTMLElement;
claimedField.addEventListener("keydown", (event) => {
  if (event.key === "Delete" && event.metaKey) {
    event.preventDefault();
    claimedField.dataset.claimedDelete = "true";
  }
});

const editor = new Editor({
  element: document.getElementById("tiptap") as HTMLElement,
  extensions: [StarterKit],
  content: "",
});

const shadowRoot = (
  document.getElementById("shadow-host") as HTMLElement
).attachShadow({ mode: "open" });
const shadowEditable = document.createElement("div");
shadowEditable.contentEditable = "true";
shadowEditable.style.cssText =
  "width:160px;font:14px/1.4 monospace;white-space:pre-wrap;border:1px solid #888";
shadowEditable.innerHTML = "test line 1<br>test line 2<br>test line 3";
shadowRoot.append(shadowEditable);

function tiptapPositionOf(needle: string): number {
  let found = -1;
  editor.state.doc.descendants((node, position) => {
    if (found !== -1 || !node.isText) return;
    const at = (node.text ?? "").indexOf(needle);
    if (at !== -1) found = position + at;
  });
  return found;
}

window.__deleteToLineEndFixture = {
  setTiptapContent: (html) => {
    editor.chain().setMeta("addToHistory", false).setContent(html).run();
  },
  focusTiptapIn: (needle, offset) => {
    editor.commands.focus(tiptapPositionOf(needle) + offset);
  },
  tiptapHtml: () => editor.getHTML(),
  tiptapUndo: () => {
    editor.commands.undo();
  },
  focusShadowText: (textIndex, offset) => {
    shadowEditable.focus();
    const texts: Text[] = [];
    const walker = document.createTreeWalker(
      shadowEditable,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      texts.push(node as Text);
    }
    const range = document.createRange();
    range.setStart(texts[textIndex], offset);
    range.collapse(true);
    const selection = window.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
  },
  shadowHtml: () => shadowEditable.innerHTML,
};
