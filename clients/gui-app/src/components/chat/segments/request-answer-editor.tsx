import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useMentionItems } from "@/components/chat/composer/picker/use-mention-items";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useWorkspaceMentionRoots } from "@/hooks/composer/use-workspace-mention-roots";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { FILE_ATTACHMENT_NODE_TYPE } from "@/lib/composer/file-attachments";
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
        <ComposerContentRenderer
          content={props.content ?? docFromText(props.text)}
          variant="message"
          className="gap-0 text-ui-sm leading-normal"
          testId={undefined}
        />
      )}
    </div>
  );
}

function LiveAnswerEditor(props: {
  readonly content: JsonContent | null;
  readonly text: string;
  readonly accessibleName: string;
  readonly placeholder: string;
  readonly mentionRoots: AnswerMentionRoots;
  readonly onChange: (content: JsonContent, text: string) => void;
  readonly onEnter: (() => void) | null;
}): ReactNode {
  const { onChange, onEnter } = props;
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [initialContent] = useState(
    () => props.content ?? docFromText(props.text),
  );
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  // Active only while it holds focus: an active composer focuses itself, and
  // only the field the person is typing in should load mention suggestions.
  const [focused, setFocused] = useState(false);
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
  useEffect(() => {
    if (focused) return;
    editorRef.current?.dismissActiveSuggestion();
    pickerStore.getState().close();
  }, [focused, pickerStore]);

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
  const onFocus = useCallback(() => setFocused(true), []);
  const onBlur = useCallback(() => setFocused(false), []);
  const onEditorReady = useCallback(() => {
    editorRef.current?.focusAtEnd("reveal-caret");
  }, []);
  return (
    // The editor takes the message box's font setting from these two
    // variables; unset, it keeps the card's own type, as the static view does.
    <div className="contents [--prompt-font-size:initial] [--traycer-font-prompt:initial]">
      <ComposerPromptEditor
        ref={editorRef}
        pickerStore={pickerStore}
        initialContent={initialContent}
        initialSelection={null}
        slashProviderId={null}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        isActive={focused}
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
        onFocus={onFocus}
        onBlur={onBlur}
        onEditorReady={onEditorReady}
      />
    </div>
  );
}

/** Plain text as a composer doc, one paragraph per line. */
function docFromText(text: string): JsonContent {
  return {
    type: "doc",
    content: text
      .split(/\r\n?|\n/)
      .map((line) =>
        line.length === 0
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] },
      ),
  };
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
