import { use } from "react";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import {
  ComposerCompositionContext,
  useChatDraftComposition,
} from "./composer-composition";
import type { ClipboardEventHandler, DragEventHandler, Ref } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";

import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import { isMac, modLabel } from "@/lib/keybindings/platform";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";
import { useIsComposerNarrow } from "@/components/home/composer/composer-narrow-hooks";
import { useCourierNarrowPlaceholder } from "@/components/courier/use-courier-chat";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

import {
  CHAT_EDITOR_CLASS,
  CHAT_PLACEHOLDER,
  FOLDERLESS_CHAT_PLACEHOLDER,
  NARROW_CHAT_PLACEHOLDER,
} from "./composer-frame";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "./composer-prompt-editor";
import type {
  PastedComposerImage,
  PastedComposerImageOutcome,
} from "./editor/extensions/chat-paste-handler";
import type { ComposerPickerStore } from "./picker/composer-picker-store";

// Mid-turn steer discovery hint (decision 8): shown as the empty-composer
// placeholder while a steer-capable turn runs, naming both keys.
const STEER_HINT_PLACEHOLDER = isMac()
  ? "Enter to queue · ⌘Enter to steer this turn"
  : "Enter to queue · Ctrl+Enter to steer this turn";
const NARROW_STEER_HINT_PLACEHOLDER = `${modLabel()}+Enter to steer`;
const NOOP = (): void => undefined;
interface ChatComposerEditorSlotProps {
  readonly ref: Ref<ComposerPromptEditorHandle>;
  readonly epicId: string;
  readonly chatId: string;
  readonly pickerStore: ComposerPickerStore;
  readonly initialContent: JsonContent;
  readonly initialSelection: { from: number; to: number } | null;
  readonly slashProviderId: GuiHarnessId;
  readonly hasPastedImageBytes: ((hash: string) => boolean) | null;
  readonly ingestPastedComposerImages:
    | ((
        images: ReadonlyArray<PastedComposerImage>,
      ) => ReadonlyArray<PastedComposerImageOutcome>)
    | null;
  readonly isActive: boolean;
  readonly disabled: boolean;
  readonly onUserInput?: (wasEmpty: boolean) => void;
  readonly onAuthoredDocumentChange?:
    | ((before: () => JsonContent | undefined) => void)
    | undefined;
  readonly onDocumentChange: (
    content: JsonContent,
    selection: { from: number; to: number },
  ) => void;
  readonly onSelectionChange: (
    selection: { from: number; to: number },
    documentChanged: boolean,
  ) => void;
  readonly onSubmit: (source: ChatComposerSubmitSource) => void;
  /** True while a Cmd+Enter here would steer the running turn (decision 8 hint). */
  readonly steerHintActive: boolean;
  /**
   * The prompt a bot's greeting asks for in place of the composer's own, or
   * `null`. Only an empty chat greets, so no steer hint competes.
   */
  readonly introPlaceholder: string | null;
  readonly onPaste: ClipboardEventHandler<HTMLElement>;
  readonly onDragOver: DragEventHandler<HTMLElement>;
  readonly onDrop: DragEventHandler<HTMLElement>;
  readonly onEditorReady: (() => void) | null;
  /** Fired when the user focuses this composer. */
  readonly onFocus: () => void;
}

/**
 * Bound to the narrow context exposed by `<ComposerShell>` so the chat
 * composer can swap placeholders without ChatComposer re-rendering on
 * width changes.
 */
export function ChatComposerEditorSlot(props: ChatComposerEditorSlotProps) {
  const {
    ref,
    epicId,
    chatId,
    pickerStore,
    initialContent,
    initialSelection,
    slashProviderId,
    hasPastedImageBytes,
    ingestPastedComposerImages,
    isActive,
    disabled,
    onDocumentChange,
    onAuthoredDocumentChange,
    onUserInput,
    onSelectionChange,
    onSubmit,
    steerHintActive,
    introPlaceholder,
    onPaste,
    onDragOver,
    onDrop,
    onEditorReady,
    onFocus,
  } = props;
  const isNarrow = useIsComposerNarrow();
  // A narrow box in a bot's chat or a thread names where the message goes,
  // so two panes side by side do not read alike.
  const courierNarrowPlaceholder = useCourierNarrowPlaceholder(chatId);
  const widePlaceholder = useIsAssistantTask(epicId)
    ? FOLDERLESS_CHAT_PLACEHOLDER
    : CHAT_PLACEHOLDER;
  const basePlaceholder =
    introPlaceholder ??
    (isNarrow
      ? (courierNarrowPlaceholder ?? NARROW_CHAT_PLACEHOLDER)
      : widePlaceholder);
  // A phone held in the hand, the installed app's or a browser's, has no
  // keyboard to name; a narrow window with a mouse still has one.
  const phoneLayout = useIsMobileViewport();
  const coarsePointer = useCoarsePointer();
  const phoneInHand = phoneLayout && coarsePointer;
  let placeholder = basePlaceholder;
  // The steer hint is entirely a naming of two keys, so where shortcut hints
  // are suppressed there is nothing left of it to show - the composer keeps
  // its ordinary placeholder rather than a hint stripped of its chord.
  if (steerHintActive && shortcutHintsVisible() && !phoneInHand) {
    placeholder = isNarrow
      ? NARROW_STEER_HINT_PLACEHOLDER
      : STEER_HINT_PLACEHOLDER;
  }

  const report = useChatDraftComposition({ epicId, chatId });
  const lostAccess = use(QueuedMessageStagesContext).accessDenial === "lost";
  const prompt = (
    <ComposerPromptEditor
      ref={ref}
      pickerStore={pickerStore}
      initialContent={initialContent}
      initialSelection={initialSelection}
      slashProviderId={slashProviderId}
      hasPastedImageBytes={hasPastedImageBytes}
      ingestPastedComposerImages={ingestPastedComposerImages}
      isActive={isActive}
      disabled={disabled || lostAccess}
      placeholder={placeholder}
      editorClassName={CHAT_EDITOR_CLASS}
      stabilizeImageAttachmentCaret
      onDocumentChange={onDocumentChange}
      onAuthoredDocumentChange={onAuthoredDocumentChange}
      onUserInput={onUserInput}
      onSelectionChange={onSelectionChange}
      onSubmit={onSubmit}
      onPaste={onPaste}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onKeyDown={undefined}
      onFocus={onFocus}
      onBlur={NOOP}
      onEditorReady={onEditorReady}
    />
  );
  return (
    <ComposerCompositionContext value={report}>
      {prompt}
    </ComposerCompositionContext>
  );
}
