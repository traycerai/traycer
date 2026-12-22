import { useState, type ReactNode } from "react";
import {
  TaskBotsSearchDraftContext,
  type TaskBotsSearchDraft,
} from "./task-rail-context";

function createSearchDraft(): TaskBotsSearchDraft {
  let held = { epicId: "", text: "" };
  return {
    read: (epicId) => (held.epicId === epicId ? held.text : ""),
    write: (epicId, text) => {
      held = { epicId, text };
    },
  };
}

/**
 * Holds the Bots search's text above everything the opening session draws
 * anew, for as long as the task's own panel is on screen.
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
