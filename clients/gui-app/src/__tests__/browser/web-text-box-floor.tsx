import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * Every size of the app's text boxes, and the message box. `?web` marks the
 * page as the website does (`clients/web/src/app.tsx`).
 * `browser-tests/web-text-box-floor.spec.ts` measures the text.
 */
if (new URLSearchParams(window.location.search).has("web")) {
  document.documentElement.dataset.webApp = "";
}

const INPUT_SIZES = ["default", "sm", "xs"] as const;
const TEXTAREA_SIZES = ["default", "sm", "xs", "code"] as const;

export function Fixture(): ReactElement {
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <div>
      {INPUT_SIZES.map((size) => (
        <Input key={size} size={size} aria-label={`input ${size}`} />
      ))}
      {TEXTAREA_SIZES.map((size) => (
        <Textarea key={size} size={size} aria-label={`textarea ${size}`} />
      ))}
      <ComposerPromptEditor
        ref={null}
        initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
        initialSelection={null}
        pickerStore={pickerStore}
        placeholder="message box"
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
    </div>
  );
}

const root = document.getElementById("root");
if (root !== null) createRoot(root).render(<Fixture />);
