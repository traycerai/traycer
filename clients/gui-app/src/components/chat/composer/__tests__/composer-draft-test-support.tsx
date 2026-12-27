import {
  ComposerCompositionContext,
  useChatDraftComposition,
} from "../composer-composition";
import { useMemo, useState } from "react";
import { recordComposerTransaction } from "@/stores/composer/composer-draft-store";
import { useChatComposerDraft } from "../use-chat-composer-draft";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";

export interface ComposerDraftSelectionRef {
  current: { readonly from: number; readonly to: number } | null;
}

export interface ComposerDraftEditorHarnessProps {
  readonly chatId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly editorRef: { current: ComposerPromptEditorHandle | null };
  readonly selectionRef: ComposerDraftSelectionRef;
  readonly isActive: boolean;
  /** Called each time the editor reports it is ready; null when unobserved. */
  readonly onReady: (() => void) | null;
  /** Whether the box takes a chip another chat left for it; absent: it takes none. */
  readonly takesMention?: boolean;
}

export function ComposerDraftEditorHarness(
  props: ComposerDraftEditorHarnessProps,
) {
  const {
    chatId,
    epicId,
    hostId,
    editorRef,
    selectionRef,
    isActive,
    onReady,
    takesMention,
  } = props;
  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const address = useMemo(() => ({ epicId, chatId }), [epicId, chatId]);
  const draft = useChatComposerDraft({
    address,
    followsStoredDraft: true,
    hostId,
    editorRef,
    editorReadyTick,
    takesMention,
    chatTitle: null,
    epicTitle: null,
  });
  const [pickerStore] = useState(() => createComposerPickerStore());

  const report = useChatDraftComposition(address);
  const prompt = (
    <ComposerPromptEditor
      ref={(instance) => {
        editorRef.current = instance;
      }}
      initialContent={draft.initialContent}
      initialSelection={draft.initialSelection}
      pickerStore={pickerStore}
      placeholder="test"
      editorClassName={undefined}
      isActive={isActive}
      disabled={false}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={draft.handleDocumentChange}
      onAuthoredDocumentChange={(before) => {
        recordComposerTransaction({ epicId, chatId }, before);
      }}
      onSelectionChange={(selection, documentChanged) => {
        selectionRef.current = selection;
        draft.handleSelectionChange(selection, documentChanged);
      }}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={() => {
        setEditorReadyTick((tick) => tick + 1);
        onReady?.();
      }}
    />
  );
  return (
    <ComposerCompositionContext value={report}>
      {prompt}
    </ComposerCompositionContext>
  );
}
