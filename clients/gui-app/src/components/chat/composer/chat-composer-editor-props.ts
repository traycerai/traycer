import type { ClipboardEventHandler, DragEventHandler, Ref } from "react";
import { PHONE_COMPOSER_EDITOR_CAP_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import { cn } from "@/lib/utils";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";

import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import { isMac, modLabel } from "@/lib/keybindings/platform";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";
import { useIsComposerNarrow } from "@/components/home/composer/composer-narrow-hooks";
import { useCourierNarrowPlaceholder } from "@/components/courier/use-courier-chat";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

import type {
  ComposerPromptEditorHandle,
  ComposerPromptEditorProps,
} from "./composer-prompt-editor";
import type {
  PastedComposerImage,
  PastedComposerImageOutcome,
} from "./editor/extensions/chat-paste-handler";
import type { ComposerPickerStore } from "./picker/composer-picker-store";

const PLACEHOLDER =
  "Ask anything, @tag files/folder, or use / to show available commands";
const NARROW_PLACEHOLDER = "Ask anything…";
// Mid-turn steer discovery hint (decision 8): shown as the empty-composer
// placeholder while a steer-capable turn runs, naming both keys.
const STEER_HINT_PLACEHOLDER = isMac()
  ? "Enter to queue · ⌘Enter to steer this turn"
  : "Enter to queue · Ctrl+Enter to steer this turn";
const NARROW_STEER_HINT_PLACEHOLDER = `${modLabel()}+Enter to steer`;
const NOOP = (): void => undefined;
export interface ChatComposerEditorSlotProps {
  readonly ref: Ref<ComposerPromptEditorHandle>;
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
  readonly onAuthoredDocumentChange?: (() => void) | undefined;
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

export type ChatComposerPlaceholder = Pick<
  ChatComposerEditorSlotProps,
  "chatId" | "introPlaceholder" | "steerHintActive"
>;

export function useChatComposerPlaceholder(
  chat: ChatComposerPlaceholder | null,
): string {
  const isNarrow = useIsComposerNarrow();
  const courierNarrowPlaceholder = useCourierNarrowPlaceholder(
    chat?.chatId ?? "",
  );
  const phoneLayout = useIsMobileViewport();
  const coarsePointer = useCoarsePointer();
  if (
    chat?.steerHintActive &&
    shortcutHintsVisible() &&
    !(phoneLayout && coarsePointer)
  ) {
    return isNarrow ? NARROW_STEER_HINT_PLACEHOLDER : STEER_HINT_PLACEHOLDER;
  }
  return (
    chat?.introPlaceholder ??
    (isNarrow ? (courierNarrowPlaceholder ?? NARROW_PLACEHOLDER) : PLACEHOLDER)
  );
}

export function chatComposerEditorProps(
  props: Omit<ChatComposerEditorSlotProps, "ref">,
): Omit<ComposerPromptEditorProps, "placeholder" | "ref"> {
  const {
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
    onPaste,
    onDragOver,
    onDrop,
    onEditorReady,
    onFocus,
  } = props;
  return {
    pickerStore,
    initialContent,
    initialSelection,
    slashProviderId,
    hasPastedImageBytes,
    ingestPastedComposerImages,
    isActive,
    disabled,
    editorClassName: cn(
      "max-h-[3.5lh] min-h-9",
      PHONE_COMPOSER_EDITOR_CAP_CLASSNAME,
    ),
    stabilizeImageAttachmentCaret: true,
    onDocumentChange,
    onAuthoredDocumentChange,
    ...(onUserInput === undefined ? {} : { onUserInput }),
    onSelectionChange,
    onSubmit,
    onPaste,
    onDragOver,
    onDrop,
    onKeyDown: undefined,
    onFocus,
    onBlur: NOOP,
    onEditorReady,
  };
}
