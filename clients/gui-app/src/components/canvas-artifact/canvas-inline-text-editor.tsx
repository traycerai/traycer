import { useContext, useLayoutEffect, useRef, useState } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { focusCanvasAround } from "@/lib/canvas-page";
import type { CanvasSelection } from "./canvas-selection-store";
import { useCanvasEditDraft } from "./use-canvas-edit-draft";
import {
  canvasSelectionIsCurrent,
  useCanvasEditAction,
  type CanvasEditResult,
} from "./use-canvas-edit-action";
import {
  CANVAS_SCRIPT_TEXT_NOTE,
  canvasRetypeEdit,
  canvasRetypeReversal,
  type CanvasRetypeChange,
  type CanvasRetypeTarget,
} from "./canvas-inline-text-edit";
import { CanvasInlineTextField } from "./canvas-inline-text-field";
import { CanvasNodeContext } from "./canvas-node-context";
import type { LiveBoardRevisions } from "./live-board-revisions";

/** Whether `field` has the keyboard, in the app's page or in a canvas page. */
function hasKeyboard(field: HTMLTextAreaElement): boolean {
  const page = field.ownerDocument;
  // A canvas page goes on naming the element it focused last.
  return page.activeElement === field && (page === document || page.hasFocus());
}

/**
 * The field a text is retyped in. It shows the typed text from the first
 * keystroke until the board itself does: once the text is sent the field takes
 * no more typing, and the owner takes it away when the board is replaced. A
 * refusal shows in it, wherever the person has clicked meanwhile.
 */
export function CanvasInlineTextEditor(props: {
  readonly revisions: LiveBoardRevisions;
  readonly selection: CanvasSelection;
  readonly target: CanvasRetypeTarget;
  readonly readText: () => Promise<string | null>;
  readonly onClose: () => void;
  /** The field was opened on a selection or a board that is not there now. */
  readonly detached: boolean;
  /** The field holds a text the person would lose, so the owner keeps it. */
  readonly onKeep: () => void;
  /** The text is being sent. */
  readonly onSend: () => void;
  /** The text is in the file, whose revision is now `sha256After`. */
  readonly onSaved: (sha256After: string) => void;
  /** `text` was sent and may be in the file: no answer came. */
  readonly onUnanswered: (text: string) => void;
}) {
  const draft = useCanvasEditDraft(props.target.text);
  const action = useCanvasEditAction(
    props.selection.artifactId,
    props.revisions,
  );
  const history = useContext(CanvasNodeContext)?.textHistory;
  const input = useRef<HTMLTextAreaElement>(null);
  const [saved, setSaved] = useState(false);
  const committing = useRef(false);
  // From the send on. The field is only drawn read-only a moment later, and a
  // key pressed in between must not show a text that is not the one sent.
  const sent = useRef(false);
  // Set once a text got no answer. The original text is a change from then on:
  // the file may hold the text that was sent.
  const reversal = useRef<CanvasRetypeChange | null>(null);
  const cancelled = useRef(false);
  // Set once Escape has asked about the text as it is now.
  const asked = useRef(false);
  const active = useRef(true);
  const isActive = (): boolean => active.current && !cancelled.current;
  // Only a still-mounted field can hold a newer draft than the one being
  // committed.
  const hasNewerDraft = (): boolean =>
    input.current !== null && input.current.value !== draft.value;
  useLayoutEffect(() => {
    const field = input.current;
    active.current = true;
    field?.focus();
    field?.select();
    return () => {
      active.current = false;
      // Taken away with the keyboard in it, the field would leave the keyboard
      // on the page's body, where the canvas hears no undo.
      if (field !== null && hasKeyboard(field)) focusCanvasAround(field);
    };
  }, []);
  const changeFor = (id: number | null): CanvasRetypeChange | null =>
    id === null
      ? reversal.current
      : canvasRetypeEdit(props.target, draft.value, props.selection);
  /** Sends the text, which is a step to undo unless it is not saved. */
  const send = async (
    change: CanvasRetypeChange,
  ): Promise<CanvasEditResult> => {
    history?.recordText(change);
    const result = await action.attempt(change.selection, change.edit);
    // Without an answer the text can be in the file, and stays a step.
    if (result !== "unknown") {
      const isSaved = result !== null && result !== "refused";
      history?.settleText(change, isSaved ? result.tid : null);
    }
    return result;
  };
  const commit = async (): Promise<void> => {
    if (!isActive() || committing.current) return;
    // A kept text still belongs to the element it was typed for.
    if (!props.detached && !canvasSelectionIsCurrent(props.selection)) {
      props.onClose();
      return;
    }
    const id = draft.submit(draft.value);
    if (id === null && reversal.current === null) {
      props.onClose();
      return;
    }
    const reject = (): void => {
      if (id !== null) draft.reject(id);
    };
    props.onSend();
    committing.current = true;
    action.setMessage(null);
    let liveText: string | null;
    try {
      liveText = await props.readText();
    } catch {
      liveText = null;
    }
    committing.current = false;
    if (cancelled.current) return;
    if (hasNewerDraft()) {
      reject();
      return;
    }
    if (liveText !== props.target.text) {
      reject();
      action.setMessage(CANVAS_SCRIPT_TEXT_NOTE);
      return;
    }
    const change = changeFor(id);
    if (change === null) {
      reject();
      action.setMessage(
        "This change crosses formatted text. Ask the agent to change it.",
      );
      return;
    }
    committing.current = true;
    sent.current = true;
    const result = await send(change);
    if (result === null || typeof result === "string") {
      committing.current = false;
      sent.current = false;
      reject();
      if (result === "unknown") {
        if (id !== null) reversal.current = canvasRetypeReversal(change);
        props.onUnanswered(draft.value);
      }
      return;
    }
    setSaved(true);
    props.onSaved(result.sha256After);
  };
  const waiting = action.pending || saved;
  return (
    <CanvasInlineTextField
      selection={props.selection}
      value={draft.value}
      readOnly={waiting}
      inputRef={input}
      onChange={(value) => {
        if (sent.current) return;
        asked.current = false;
        draft.change(value);
        props.onKeep();
      }}
      onBlur={() => {
        // The question takes the keyboard from the whole page, before or after
        // its answer. The field stays the page's focused element then, and the
        // person has not left it.
        const field = input.current;
        if (asked.current && field?.ownerDocument.activeElement === field)
          return;
        void commit();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.code === "Escape") {
          event.preventDefault();
          // Too late to take back, and a refusal must still be seen.
          if (sent.current && !saved) return;
          // A text that could not be saved is nowhere but in this field.
          if (
            !saved &&
            (props.detached || action.message !== null) &&
            draft.value !== props.target.text
          ) {
            asked.current = true;
            if (
              !window.confirm("Discard this text? Unsaved text will be lost.")
            )
              return;
          }
          cancelled.current = true;
          props.onClose();
        }
        if (
          event.code === "Enter" &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          void commit();
        }
      }}
    >
      {waiting ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
      {action.message === null ? null : (
        <p
          role="status"
          className="rounded border bg-popover p-2 text-ui-xs text-destructive"
        >
          {action.message}
        </p>
      )}
    </CanvasInlineTextField>
  );
}
