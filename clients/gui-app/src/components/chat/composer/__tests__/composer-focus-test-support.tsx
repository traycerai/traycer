import { useState, type ReactNode } from "react";

import {
  PaneActivationFocusIntentContext,
  usePaneActivationOwnership,
} from "@/components/epic-canvas/pane-activation";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";

/**
 * A surface as a top-level tab mounts one: pane activation around a
 * presentation boundary, whose pane-focus probe the composer registers with.
 */
export function FocusTestSurface(props: {
  readonly focused: boolean;
  readonly activate: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const paneActivation = usePaneActivationOwnership({
    active: props.focused,
    activate: props.activate,
  });
  return (
    <PaneActivationFocusIntentContext.Provider
      value={paneActivation.focusIntent}
    >
      <div onFocusCapture={paneActivation.onFocusCapture}>
        <SurfacePresentationBoundary visible focused={props.focused}>
          {props.children}
        </SurfacePresentationBoundary>
      </div>
    </PaneActivationFocusIntentContext.Provider>
  );
}

/** The production composer editor, empty; `label` is its placeholder. */
export function FocusTestEditor(props: {
  readonly label: string;
  readonly isActive: boolean;
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={null}
      initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder={props.label}
      editorClassName={undefined}
      isActive={props.isActive}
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
      interceptKeyDown={null}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={null}
    />
  );
}
