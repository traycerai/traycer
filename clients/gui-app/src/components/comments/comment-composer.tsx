import type { SharedCommentComposerDraft } from "./thread-drafts";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import Mention, {
  type MentionNodeAttrs,
  type MentionOptions,
} from "@tiptap/extension-mention";
import { PluginKey } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { exitSuggestion } from "@tiptap/suggestion";
import { readEditorSelection } from "@/editor-core/read-editor-selection";
import { mountedEditorView } from "@/editor-core/observe-mounted-editor-view";
import {
  editorOverlayAttachment,
  onEditorOverlayDetach,
  readEditorOverlayAnchor,
} from "@/editor-core/editor-overlay-scope";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { dataAttributeMap } from "@/components/chat/composer/editor/extensions/attribute-helpers";
import type { HostRpcRegistry } from "@/lib/host";
import { useEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";
import { useStayInViewWhileTyping } from "./use-stay-in-view-while-typing";
import { useShortKeyboardViewport } from "@/hooks/ui/use-keyboard-focus-layout";
import {
  useMentionCollaboratorsForClient,
  type MentionCollaborator,
} from "@/hooks/comments/use-mention-collaborators";
import {
  CommentMentionPortal,
  type MentionSuggestionListHandle,
} from "./collaborator-mention-suggestion";
import { filterCollaborators, useStableCollaboratorRef } from "./mention-utils";

const MAX_MENTION_RESULTS = 8;
const commentMentionPluginKey = new PluginKey("comment-mention");

interface PickedPersonAttrs extends MentionNodeAttrs {
  readonly contextType: "user";
}

/**
 * Keeps what a mention is of. The host notifies only those whose mention says
 * `contextType: "user"`, and a schema without the attribute would drop it, also
 * from a saved comment opened for editing.
 */
const CommentMention = Mention.extend<
  MentionOptions<MentionCollaborator, PickedPersonAttrs>
>({
  addAttributes() {
    return { ...this.parent?.(), ...dataAttributeMap(["contextType"]) };
  },
});

interface MentionAttrs {
  readonly id: string | null;
  readonly label: string | null;
}

/**
 * Type-guarded narrowing for a Tiptap mention node's `attrs` bag. Tiptap
 * types `node.attrs` as `Record<string, any>` and there is no schema-level
 * guarantee that a third-party render pass left the expected mention keys
 * in place. Read each field defensively so a malformed mention can't crash
 * the renderText path.
 */
function readMentionAttrs(attrs: unknown): MentionAttrs {
  if (attrs === null || typeof attrs !== "object") {
    return { id: null, label: null };
  }
  const bag: Record<string, unknown> = { ...attrs };
  const id = typeof bag.id === "string" ? bag.id : null;
  const label = typeof bag.label === "string" ? bag.label : null;
  return { id, label };
}

export interface CommentComposerProps {
  readonly interactionBlocked?: boolean;
  readonly canInteract?: () => boolean;
  /** Nothing can be sent for now. The text can still be written. */
  readonly submitBlocked?: boolean;
  /** Epic the composer is mounted under - drives the mention picker source. */
  readonly epicId: string;
  /** The host serving the surface this composer was mounted from - the tab's
   *  client under a collab tile, the Epic session's under the sidebar. Passed
   *  rather than read here because this component is mounted from BOTH, and an
   *  ambient app-wide read would offer the wrong machine's collaborators
   *  (D15). */
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  /** Initial JSONContent. Pass `null` for a blank composer (most flows). */
  readonly initialContent: JsonContent | null;
  readonly sharedDraft?: SharedCommentComposerDraft;
  /** Unsent text to take back once the box is empty; newer text stays. */
  readonly returned?: {
    readonly content: JsonContent;
    readonly onTaken: () => void;
  } | null;
  readonly onContentChange?: () => void;
  readonly placeholder: string;
  /** Whether to grab focus on mount. Used by the floating draft popover and
   *  by inline reply composers. */
  readonly focusOnMount: boolean;
  readonly submitLabel: string;
  /** A save that Submit started is under way, which its button shows. While
   *  `sharedDraft` is pending for anything else, the button is only off. */
  readonly isPending: boolean;
  /** Called with the parsed JSONContent on submit. The composer leaves
   *  network state to the caller, and does not clear itself: the caller
   *  empties `sharedDraft`. */
  readonly onSubmit: (content: JsonContent) => Promise<void>;
  /** Optional cancel hook. Receives `isDirty` so callers can decide whether
   *  to confirm before discarding. */
  readonly onCancel: ((isDirty: boolean) => void) | null;
  /**
   * Controls on the footer's left, apart from Cancel and Submit on the right:
   * a destination the text can go to instead of becoming a comment.
   */
  readonly leadingActions: ReactNode;
  readonly className: string | undefined;
  readonly ref?: Ref<CommentComposerHandle>;
}

export interface CommentComposerHandle {
  isDirty(): boolean;
  /** The document as typed so far, for a destination other than Submit. */
  getContent(): JsonContent;
  /** Imperatively focus the editor, with the caret where it was (used after
   *  Submit so the user can keep typing in the next reply slot without
   *  click-fishing, and after a press that leaves the box open). */
  focus(): void;
  /** The same at once, where `focus` does it a frame later. */
  focusNow(): void;
  /** Take the latest native selection before the hidden box loses focus. */
  rememberSelection(): void;
  /** Focus the editor with the caret behind the text, to go on writing it. */
  focusEnd(): void;
}

interface SuggestionRenderState {
  readonly items: ReadonlyArray<{
    readonly userId: string;
    readonly displayName: string;
    readonly email: string;
  }>;
  readonly command: (attrs: { id: string; label: string }) => void;
  readonly clientRect: (() => DOMRect | null) | null;
}

function takesNoSubmit(props: CommentComposerProps): boolean {
  return props.sharedDraft?.pending === true || props.submitBlocked === true;
}

function SubmitButton(props: {
  readonly label: string;
  readonly isPending: boolean;
  readonly disabled: boolean;
  readonly onSubmit: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      disabled={props.disabled || props.isPending}
      onClick={props.onSubmit}
    >
      {props.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {props.label}
    </Button>
  );
}

/**
 * Small Tiptap editor used to author comment-thread content.
 *
 * Storage shape mirrors Views: the host RPC payloads carry `JSONContent`,
 * so a comment authored here renders identically in Views and vice versa.
 * `Collaboration` is intentionally absent - the composer is private to the
 * local user until they hit Submit; the thread Y.Map only learns about it
 * through the host RPC.
 *
 * Render the mention list in React so the plugin can delegate arrows and
 * Enter through its ref. The plugin clears the list itself on Escape.
 * Floating UI positions the list.
 */
export function CommentComposer(props: CommentComposerProps) {
  const {
    epicId,
    hostClient,
    initialContent,
    placeholder,
    focusOnMount,
    submitLabel,
    isPending,
    onSubmit,
    onCancel,
    leadingActions,
    className,
    ref,
  } = props;

  const sharedDraftRef = useRef(props.sharedDraft);
  const canInteractRef = useRef(props.canInteract);
  const onContentChangeRef = useRef(props.onContentChange);
  useLayoutEffect(() => {
    canInteractRef.current = props.canInteract;
    onContentChangeRef.current = props.onContentChange;
  }, [props.canInteract, props.onContentChange]);
  useEffect(() => {
    sharedDraftRef.current = props.sharedDraft;
  }, [props.sharedDraft]);
  const collaborators = useMentionCollaboratorsForClient(hostClient, epicId);
  const collaboratorsRef = useStableCollaboratorRef(collaborators);
  const suggestionHandleRef = useRef<MentionSuggestionListHandle | null>(null);
  const [suggestionState, setSuggestionState] =
    useState<SuggestionRenderState | null>(null);
  // "The user has changed this document", which is NOT "the document is
  // non-empty": an edit composer opens holding a saved comment, and closing it
  // untouched loses nothing. Tiptap fires `onUpdate` only for a transaction
  // that actually changed the doc - never for the initial `content`, and never
  // for a caret move - so the first call IS the first user edit.
  const [hasUserEdits, setHasUserEdits] = useState(false);
  // The park veto (`lib/epics/epic-draft-guard.ts`). This editor is the only
  // place its text exists until Submit fires the host RPC, and every one of
  // this composer's mount points sits inside the subtree a park unmounts - the
  // sidebar's thread cards, the collab tile's floating draft popover.
  //
  // EMPTY IS NOT THE SAME FACT IN THE TWO COMPOSERS, and treating it as one
  // discarded work. For a NEW comment, emptying really does leave nothing to
  // lose, so the guard releases. For an EDIT composer, emptying IS the edit:
  // the deletion exists only here, and a park that unmounts it remounts the
  // editor holding `initialContent` again - the saved comment the user was in
  // the middle of clearing or replacing, silently restored over their work.
  //
  // So `hasUserEdits` gates both (a pristine edit composer holds nothing), and
  // only a new composer that has returned to its opening empty state is
  // released.
  const isEditingSavedComment = initialContent !== null;

  // Stable refs so closures inside `useEditor`'s deps-`[]` capture do not
  // see a stale callback once the parent re-renders with new handlers.
  const onSubmitRef = useRef(onSubmit);
  // Close the gap before Query's pending state renders, for both clicks and
  // keyboard shortcuts. Keep the latch until the caller finishes saving.
  const submittingRef = useRef(false);
  const isPendingRef = useRef(isPending);
  const submitBlockedRef = useRef(props.submitBlocked);
  const onCancelRef = useRef(onCancel);
  // Editor's `handleKeyDown` is captured under `useEditor`'s `[]` deps so it
  // would see a stale `suggestionState`. Mirror it in a ref so Escape can
  // distinguish "close suggestion popup" from "cancel composer".
  const suggestionActiveRef = useRef(false);
  // Focusing restored draft text can move the caret into an old @query.
  // That text matches the plugin pattern but belongs to a dismissed picker.
  const inactiveMentionDoc = useRef<ProseMirrorNode | null>(null);

  useEffect(() => {
    onSubmitRef.current = onSubmit;
  }, [onSubmit]);

  useEffect(() => {
    isPendingRef.current = isPending;
    submitBlockedRef.current = props.submitBlocked;
  }, [isPending, props.submitBlocked]);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    suggestionActiveRef.current = suggestionState !== null;
  }, [suggestionState]);

  const mentionExtension = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs -- Tiptap invokes suggestion callbacks outside React render; the ref keeps the editor instance stable while reading the latest collaborators.
      CommentMention.configure({
        HTMLAttributes: { class: "comment-mention" },
        renderText({ node }) {
          const attrs = readMentionAttrs(node.attrs);
          const display =
            attrs.label !== null && attrs.label.length > 0
              ? attrs.label
              : (attrs.id ?? "");
          return `@${display}`;
        },
        deleteTriggerWithBackspace: true,
        suggestion: {
          char: "@",
          pluginKey: commentMentionPluginKey,
          allowSpaces: false,
          allow: ({ editor, state }) =>
            editorOverlayAttachment(editor) !== null &&
            inactiveMentionDoc.current?.eq(state.doc) !== true,
          items: ({ query }) =>
            filterCollaborators(collaboratorsRef.current, query, {
              maxResults: MAX_MENTION_RESULTS,
            }).slice(),
          render: () => ({
            onStart(p) {
              if (canInteractRef.current?.() === false) return;
              const attachment = editorOverlayAttachment(p.editor);
              if (submittingRef.current || attachment === null) return;
              setSuggestionState({
                items: p.items,
                command: (attrs) => {
                  attachment.read(() =>
                    p.command({ ...attrs, contextType: "user" }),
                  );
                },
                clientRect: () =>
                  attachment.read(() => p.clientRect?.() ?? null),
              });
            },
            onUpdate(p) {
              if (canInteractRef.current?.() === false) return;
              const attachment = editorOverlayAttachment(p.editor);
              if (submittingRef.current || attachment === null) return;
              setSuggestionState({
                items: p.items,
                command: (attrs) => {
                  attachment.read(() =>
                    p.command({ ...attrs, contextType: "user" }),
                  );
                },
                clientRect: () =>
                  attachment.read(() => p.clientRect?.() ?? null),
              });
            },
            onKeyDown(p) {
              if (canInteractRef.current?.() === false) return true;
              if (submittingRef.current) return false;
              if (p.event.key === "Escape") {
                setSuggestionState(null);
                return false;
              }
              return suggestionHandleRef.current?.onKeyDown(p.event) ?? false;
            },
            onExit() {
              setSuggestionState(null);
            },
          }),
        },
      }),
    [collaboratorsRef],
  );

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          // Default `link` mark + heading + horizontal rule are noisy inside a
          // comment box; the editor still supports bold/italic/code/lists.
          heading: false,
          horizontalRule: false,
          link: false,
          blockquote: false,
          codeBlock: false,
        }),
        Placeholder.configure({
          // A line left empty in a written comment takes no hint.
          placeholder: ({ editor: current }) =>
            current.isEmpty ? placeholder : "",
          emptyEditorClass: "is-editor-empty",
        }),
        mentionExtension,
      ],
      content: props.sharedDraft?.content ?? initialContent ?? "",
      autofocus: focusOnMount ? "end" : false,
      immediatelyRender: false,
      editorProps: {
        attributes: {
          // Long text scrolls inside the editor so the box never outgrows
          // the window: the new-comment boxes are fixed or absolutely placed
          // and nothing scrolls them, so a taller box would put its own
          // Submit button out of reach. The cap is a share of the safe
          // height, which also shrinks for the phone keyboard.
          class: cn(
            "tc-editor-prose prose prose-sm dark:prose-invert md-prose max-w-none",
            "min-h-[3.5rem] max-h-[calc(var(--spacing-safe-dvh)*0.4)] w-full overflow-y-auto rounded-md border border-input bg-background px-3 py-2",
            "text-ui-sm leading-relaxed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          ),
          "data-slot": "comment-composer-editor",
          "aria-label": placeholder,
        },
        handleKeyDown(_view, event) {
          if (canInteractRef.current?.() === false) return true;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submitFromEditor();
            return true;
          }
          if (event.key === "Escape" && !suggestionActiveRef.current) {
            event.preventDefault();
            cancelFromEditor();
            return true;
          }
          return false;
        },
      },
      onUpdate({ editor: e }) {
        inactiveMentionDoc.current = null;
        setHasUserEdits(true);
        sharedDraftRef.current?.onChange(e.getJSON(), e.isEmpty);
        onContentChangeRef.current?.();
      },
    },
    // Editor identity is intentionally tile-stable: rebuilding would lose
    // draft text. Mention extension closes over refs so it picks up fresh
    // collaborator data without a teardown.
    [],
  );

  const dismissMentionMenu = useEffectEvent(() => {
    const view = editor === null ? null : mountedEditorView(editor);
    if (view !== null) {
      inactiveMentionDoc.current = view.state.doc;
      exitSuggestion(view, commentMentionPluginKey);
    }
    suggestionActiveRef.current = false;
    setSuggestionState(null);
  });
  useLayoutEffect(() => {
    if (editor === null) return;
    inactiveMentionDoc.current = editor.state.doc;
    return onEditorOverlayDetach(editor, dismissMentionMenu);
  }, [editor]);

  const isEmpty = useEditorState({
    editor,
    // Before the editor mounts, answer from the content it will open with:
    // an edit composer's Save must not flash disabled on the first frames.
    selector: ({ editor: current }) =>
      current?.isEmpty ??
      (props.sharedDraft?.content ?? initialContent) === null,
  });
  useEpicDraftGuard(
    epicId,
    (props.sharedDraft?.dirty ?? hasUserEdits) &&
      (isEditingSavedComment || !isEmpty),
  );

  useEffect(() => {
    const draft = props.sharedDraft;
    if (editor === null || draft === undefined) return;
    const content = draft.content ?? {
      type: "doc",
      content: [{ type: "paragraph" }],
    };
    if (JSON.stringify(editor.getJSON()) !== JSON.stringify(content))
      editor.commands.setContent(content, { emitUpdate: false });
    editor.setEditable(!draft.pending, false);
  }, [editor, props.sharedDraft]);

  const takeReturned = useEffectEvent(() => {
    const returned = props.returned;
    if (editor === null || returned === null || returned === undefined) return;
    if (!editor.isEmpty || submittingRef.current) return;
    // As typed, so it is guarded and shared like any draft. No focus: the
    // person may be anywhere by now.
    editor.commands.setContent(returned.content, { emitUpdate: true });
    returned.onTaken();
  });
  useEffect(() => takeReturned(), [editor, props.returned?.content, isEmpty]);

  const submitFromEditor = useCallback(async () => {
    const e = editor;
    if (
      e === null ||
      e.isEmpty ||
      submittingRef.current ||
      isPendingRef.current ||
      submitBlockedRef.current === true ||
      sharedDraftRef.current?.pending === true
    )
      return;
    submittingRef.current = true;
    setSuggestionState(null);
    // Freeze only the editor whose content was submitted. Otherwise typing
    // during a slow save produces unsent text that success would discard.
    e.setEditable(false, false);
    const releaseSubmission = () => {
      submittingRef.current = false;
      if (!e.isDestroyed) e.setEditable(true, false);
    };
    try {
      await onSubmitRef.current(e.getJSON());
    } catch (error) {
      releaseSubmission();
      // Mutation hooks report RPC failures. Unexpected completion errors must
      // still reach the application's error reporting.
      if (!(error instanceof HostRpcError)) throw error;
      return;
    }
    releaseSubmission();
  }, [editor, setSuggestionState]);

  const cancelFromEditor = useCallback(() => {
    const handler = onCancelRef.current;
    if (handler === null) return;
    const isDirty = editor !== null && !editor.isEmpty;
    handler(isDirty);
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({
      isDirty() {
        return editor !== null && !editor.isEmpty;
      },
      getContent() {
        return editor?.getJSON() ?? { type: "doc", content: [] };
      },
      focus() {
        // A composer that is opening is about to take the keyboard by itself.
        // Asked as well, it would take it twice, the second time from whatever
        // was given it in between.
        if (editor === null || (focusOnMount && !editor.isInitialized)) return;
        editor.commands.focus();
      },
      focusNow() {
        if (editor === null || !editor.isInitialized) return;
        readEditorOverlayAnchor(editor, (view) => view.focus());
        editor.commands.scrollIntoView();
      },
      rememberSelection() {
        if (editor === null || !editor.isInitialized) return;
        readEditorOverlayAnchor(editor, (view) => {
          const selection = readEditorSelection(view);
          if (!selection.eq(view.state.selection))
            view.dispatch(view.state.tr.setSelection(selection));
        });
      },
      focusEnd() {
        editor?.commands.focus("end");
      },
    }),
    [editor, focusOnMount],
  );

  // A phone on its side has little height left over its keyboard. One of two
  // tiles on a tablet is as short of width, so there the buttons go below.
  const buttonsBesideText = useShortKeyboardViewport();
  const [box, setBox] = useState<HTMLElement | null>(null);
  useStayInViewWhileTyping(box);

  if (editor === null) return null;

  return (
    <div
      ref={setBox}
      data-slot="comment-composer"
      // The phone app closes the keyboard on a tap outside the text. For a tap
      // on these buttons that would move them from under the finger before the
      // tap's click, and the first press would do nothing.
      data-text-entry-popup=""
      className={cn(
        "flex w-full scroll-mb-2 gap-2",
        buttonsBesideText
          ? "items-end @max-xl/comment-box:flex-col @max-xl/comment-box:items-stretch **:data-[slot=comment-composer-editor]:max-h-16 **:data-[slot=comment-composer-editor]:min-h-0"
          : "flex-col",
        className,
      )}
    >
      <EditorContent editor={editor} className="min-w-32 flex-1" />
      <div className="flex min-w-0 items-center justify-end gap-2">
        {leadingActions === null ? null : (
          <div className="flex min-w-0 flex-1 items-center">
            {leadingActions}
          </div>
        )}
        {onCancel === null ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={cancelFromEditor}
          >
            Cancel
          </Button>
        )}
        <SubmitButton
          label={submitLabel}
          isPending={isPending}
          disabled={isEmpty || takesNoSubmit(props)}
          onSubmit={() => void submitFromEditor()}
        />
      </div>
      {suggestionState === null ? null : (
        <CommentMentionPortal
          editor={editor}
          inert={props.interactionBlocked}
          ref={suggestionHandleRef}
          items={suggestionState.items}
          command={(attrs) => {
            if (!submittingRef.current && props.canInteract?.() !== false)
              suggestionState.command(attrs);
          }}
          getReferenceClientRect={suggestionState.clientRect}
        />
      )}
    </div>
  );
}
