import { mergeRefs } from "@/lib/merge-refs";
import { docFromText } from "./request-question-values";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer";
import { AnswerContent } from "@/components/chat/segments/answer-content";
import { ComposerMenu } from "@/components/chat/composer/menu/composer-menu";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { useWorkspaceMentionRoots } from "@/hooks/composer/use-workspace-mention-roots";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { FILE_ATTACHMENT_NODE_TYPE } from "@/lib/composer/file-attachments";
import { mentionProviderRegistry } from "@/lib/composer/mentions";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { cn } from "@/lib/utils";

/** Where an answer's `@` mentions look: the chat's working folders. */
export interface AnswerMentionRoots {
  readonly roots: ReadonlyArray<string>;
  /** No folders of its own: offer the host's registered folders instead. */
  readonly fallbackToGlobal: boolean;
}

const TEXT_CLASS =
  "max-h-[3lh] min-h-0 w-full overflow-y-auto whitespace-pre-wrap wrap-break-word text-ui-sm leading-normal";

const NOOP = (): void => undefined;

/**
 * A typed answer on a question card: the message box's editor, `@` mentions
 * and all, with no slash commands and no attachments. Drawn static until the
 * person clicks or tabs into it, so a transcript of question cards holds no
 * editor it was not asked for.
 */
export function RequestAnswerEditor(props: {
  /** The editor doc from the draft; `null` until the person edits. */
  readonly content: JsonContent | null;
  readonly editorRef?: RefObject<ComposerPromptEditorHandle | null>;
  /** The answer as plain text: seeds the editor while `content` is `null`. */
  readonly text: string;
  readonly accessibleName: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  /** Mount live and focused: the person just picked this field. */
  readonly startLive: boolean;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onChange: (content: JsonContent, text: string) => void;
  /** Enter's action, or `null` while the card's primary button is off. */
  readonly onEnter: (() => void) | null;
}): ReactNode {
  const [live, setLive] = useState(props.startLive);
  if (props.disabled && live) setLive(false);
  // ponytail: stays live until the row unmounts; deactivate on blur if many fields are ever live at once
  if (live && !props.disabled) {
    return <LiveAnswerEditor {...props} />;
  }
  return (
    <div
      role="textbox"
      aria-label={props.accessibleName}
      aria-multiline="true"
      aria-disabled={props.disabled || undefined}
      tabIndex={props.disabled ? -1 : 0}
      data-question-answer-input={props.disabled ? undefined : "transcript"}
      className={cn(
        TEXT_CLASS,
        "min-h-[1lh] min-w-0 flex-1 cursor-text text-foreground outline-none",
        props.disabled && "cursor-not-allowed opacity-60",
      )}
      onFocus={() => {
        if (!props.disabled) setLive(true);
      }}
    >
      {props.text.length === 0 ? (
        <span data-find-skip="" className="text-muted-foreground">
          {props.placeholder}
        </span>
      ) : (
        <StaticAnswer content={props.content} text={props.text} />
      )}
    </div>
  );
}

function StaticAnswer(props: {
  readonly content: JsonContent | null;
  readonly text: string;
}): ReactNode {
  const className = "gap-0 text-ui-sm leading-normal";
  const drawn = (
    <ComposerContentRenderer
      content={props.content ?? docFromText(props.text)}
      variant="message"
      className={className}
      testId={undefined}
    />
  );
  // A sent answer comes back as text alone.
  return props.content === null ? (
    <AnswerContent
      text={props.text}
      variant="message"
      className={className}
      plain={drawn}
    />
  ) : (
    drawn
  );
}

function LiveAnswerEditor(props: {
  readonly content: JsonContent | null;
  readonly editorRef?: RefObject<ComposerPromptEditorHandle | null>;
  readonly text: string;
  readonly accessibleName: string;
  readonly placeholder: string;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onChange: (content: JsonContent, text: string) => void;
  readonly onEnter: (() => void) | null;
}): ReactNode {
  const { onChange, onEnter } = props;
  const surfaceId = useId();
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [initialContent] = useState(
    () => props.content ?? docFromText(props.text),
  );
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const mergedRef = useMemo(
    () => mergeRefs(editorRef, props.editorRef),
    [props.editorRef],
  );
  // Editor focus governs `isActive` so only the field holding the caret
  // registers as the active composer. Surface focus stays true while focus
  // moves into the portalled mention menu or its filter popover, so Shift+Tab
  // and filter edits keep the menu open until focus leaves the whole surface.
  const [editorFocused, setEditorFocused] = useState(false);
  const [surfaceFocused, setSurfaceFocused] = useState(false);
  const paneFocused = usePaneFocused();
  const tabSelected = useTabBodySelected();
  const scope = useChatAttachmentScope();
  const hostClient = useTabHostClient();
  const tabHostId = useTabHostId();
  const mentionRoots = useWorkspaceMentionRoots(
    props.mentionRoots.roots,
    props.mentionRoots.fallbackToGlobal,
    tabHostId,
  );
  useMentionItems({
    pickerStore,
    hostClient,
    mentionRoots,
    currentEpicId: scope?.epicId ?? null,
    currentChatId: scope?.chatId ?? null,
  });
  const keepPickerOpen = surfaceFocused && paneFocused && tabSelected;
  useEffect(() => {
    if (keepPickerOpen) return;
    editorRef.current?.dismissActiveSuggestion();
    pickerStore.getState().close();
  }, [keepPickerOpen, pickerStore]);

  const onDocumentChange = useCallback(
    (content: JsonContent) => {
      // An answer is text only. A paste or drop that brought in an image or
      // file chip is taken back out rather than left to vanish on send.
      const stripped = withoutAttachments(content);
      if (stripped !== content) {
        editorRef.current?.setContent(stripped, null);
        return;
      }
      onChange(content, extractPlainTextFromComposerJSONContent(content));
    },
    [onChange],
  );
  const onSubmit = useCallback(() => onEnter?.(), [onEnter]);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    // The mention list has already taken its Escape; nothing past the field
    // acts on one pressed here.
    if (event.key === "Escape") event.stopPropagation();
  }, []);
  const onEditorFocus = useCallback(() => setEditorFocused(true), []);
  const onEditorBlur = useCallback(() => setEditorFocused(false), []);
  const onSurfaceFocus = useCallback(() => setSurfaceFocused(true), []);
  const onSurfaceBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      // Inspect `relatedTarget` synchronously instead of deferring to a
      // microtask: during native Tab traversal in Chromium, microtasks drain
      // between `focusout` and `focusin`.
      if (
        isWithinOwnedSurface(
          event.currentTarget,
          surfaceId,
          event.relatedTarget,
        )
      ) {
        return;
      }
      setSurfaceFocused(false);
    },
    [surfaceId],
  );
  const onEditorReady = useCallback(() => {
    editorRef.current?.focusAtEnd("reveal-caret");
  }, []);
  return (
    <ComposerFocusSurfaceContext value={surfaceId}>
      {/* The editor takes the message box's font setting from these two
          variables; unset, it keeps the card's own type, as the static view does. */}
      <div
        className="contents [--prompt-font-size:initial] [--traycer-font-prompt:initial]"
        data-composer-shell={surfaceId}
        data-question-answer-input="transcript"
        onFocusCapture={onSurfaceFocus}
        onBlurCapture={onSurfaceBlur}
      >
        <ComposerMenu
          pickerStore={pickerStore}
          replyRow={null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />
        <ComposerPromptEditor
          ref={mergedRef}
          pickerStore={pickerStore}
          initialContent={initialContent}
          initialSelection={null}
          slashProviderId={null}
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          isActive={editorFocused}
          disabled={false}
          placeholder={props.placeholder}
          accessibleName={props.accessibleName}
          editorClassName={TEXT_CLASS}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={onDocumentChange}
          onSelectionChange={NOOP}
          onSubmit={onSubmit}
          // Files and images are not taken; the editor already refuses to insert
          // a file-like paste or drop as text.
          onPaste={NOOP}
          onDragOver={NOOP}
          onDrop={NOOP}
          onKeyDown={onKeyDown}
          onFocus={onEditorFocus}
          onBlur={onEditorBlur}
          onEditorReady={onEditorReady}
        />
      </div>
    </ComposerFocusSurfaceContext>
  );
}

/**
 * Whether `target` belongs to this answer editor or its portalled mention menu
 * / filter popover.
 */
function isWithinOwnedSurface(
  container: HTMLElement,
  surfaceId: string,
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Node)) return false;
  if (container.contains(target)) return true;
  const element = target instanceof Element ? target : target.parentElement;
  const owner = element?.closest<HTMLElement>("[data-composer-menu-owner]");
  return owner?.getAttribute("data-composer-menu-owner") === surfaceId;
}

const ATTACHMENT_TYPES = new Set([
  "imageAttachment",
  "attachmentGroup",
  FILE_ATTACHMENT_NODE_TYPE,
]);

/** `content` without attachment nodes; the same object when it has none. */
function withoutAttachments(content: JsonContent): JsonContent {
  const children = content.content;
  if (children === undefined) return content;
  let changed = false;
  const next: JsonContent[] = [];
  for (const child of children) {
    if (child.type !== undefined && ATTACHMENT_TYPES.has(child.type)) {
      changed = true;
      continue;
    }
    const kept = withoutAttachments(child);
    if (kept !== child) changed = true;
    next.push(kept);
  }
  if (!changed) return content;
  // A doc needs a block: one that held only attachments empties to a line.
  return {
    ...content,
    content:
      content.type === "doc" && next.length === 0
        ? [{ type: "paragraph" }]
        : next,
  };
}
