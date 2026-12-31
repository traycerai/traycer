import { useState, type ReactNode } from "react";
import {
  TaskBotsSearchDraftContext,
  type TaskBotsSearchDraft,
} from "./task-rail-context";

function createSearchDraft(): TaskBotsSearchDraft {
  let held = { epicId: "", text: "" };
  let selection: Pick<
    HTMLInputElement,
    "selectionStart" | "selectionEnd" | "selectionDirection"
  > | null = null;
  return {
    read: (epicId) => (held.epicId === epicId ? held.text : ""),
    write: (epicId, text) => {
      held = { epicId, text };
      selection = null;
    },
    // Layout cleanup runs before the old field disappears. The new field
    // can take this selection only in the same commit, before passive
    // cleanup clears the draft. Never take focus back from another control.
    leave: (epicId, input) => {
      if (held.epicId !== epicId || input.ownerDocument.activeElement !== input)
        return;
      const { selectionStart, selectionEnd, selectionDirection } = input;
      selection = { selectionStart, selectionEnd, selectionDirection };
    },
    resume: (epicId, input) => {
      const doc = input.ownerDocument;
      if (
        selection === null ||
        held.epicId !== epicId ||
        doc.activeElement !== doc.body
      )
        return;
      const { selectionStart, selectionEnd, selectionDirection } = selection;
      selection = null;
      input.focus({ preventScroll: true });
      input.setSelectionRange(
        selectionStart,
        selectionEnd,
        selectionDirection ?? "none",
      );
    },
  };
}

/**
 * Holds the Bots search's text above everything the opening session draws
 * anew.
 */
export function TaskBotsSearchDraftScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [draft] = useState(createSearchDraft);
  return (
    <TaskBotsSearchDraftContext value={draft}>
      {props.children}
    </TaskBotsSearchDraftContext>
  );
}
