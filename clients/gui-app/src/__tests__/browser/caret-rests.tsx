import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CanvasAddon } from "@xterm/addon-canvas";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { installCaretRest } from "@/lib/dom/caret-rest";
import "@/index.css";

/**
 * The boxes whose cursor stops blinking in a window left untouched, side by
 * side: the real message box, the two plain text boxes, a CodeMirror editor,
 * which draws a cursor of its own, and a terminal drawn by the patched canvas
 * add-on.
 * `browser-tests/caret-rests.spec.ts` moves the page's clock.
 */
interface ProbeWindow extends Window {
  __caretRests: {
    composer: ComposerPromptEditorHandle | null;
    terminal: Terminal | null;
  };
}
const probeWindow: ProbeWindow = Object.assign(window, {
  __caretRests: { composer: null, terminal: null },
});

const EMPTY: JsonContent = { type: "doc", content: [{ type: "paragraph" }] };

function TerminalBox() {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const terminal = new Terminal({ cols: 40, rows: 6, cursorBlink: true });
    terminal.open(box);
    terminal.loadAddon(new CanvasAddon());
    terminal.write("$ ", () => {
      probeWindow.__caretRests.terminal = terminal;
    });
    return () => {
      probeWindow.__caretRests.terminal = null;
      terminal.dispose();
    };
  }, []);
  return <div ref={boxRef} data-testid="terminal" />;
}

export function Fixture() {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [text, setText] = useState("a document");
  useEffect(installCaretRest, []);
  return (
    <>
      <div data-testid="message-box">
        <ComposerPromptEditor
          ref={(handle) => {
            probeWindow.__caretRests.composer = handle;
          }}
          initialContent={EMPTY}
          initialSelection={null}
          pickerStore={pickerStore}
          placeholder="Message"
          editorClassName="min-h-16 w-full"
          isActive
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={() => undefined}
          onUserInput={() => undefined}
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
      </div>
      <input aria-label="One line" defaultValue="a line" />
      <textarea aria-label="Several lines" defaultValue="some lines" />
      <div className="h-[40vh]">
        <MarkdownEditPreview
          value={text}
          onChange={setText}
          language="markdown"
          readOnly={false}
          placeholder={undefined}
          ariaLabel="Document"
          testId="document"
          showPreview={false}
        />
      </div>
      <TerminalBox />
    </>
  );
}

const container = document.getElementById("root");
if (container !== null) createRoot(container).render(<Fixture />);
