import { useLayoutEffect, useRef } from "react";
import type { StoreApi } from "zustand/vanilla";
import type {
  ActivityGroupOpenChoices,
  ActivityGroupOpenState,
} from "@/stores/chats/activity-group-open-store-context";
import type { FoldedOutsideRows } from "./courier-outside-folds";
import type { ActivityLine } from "./outside-activity";
import {
  activityPartTargetKey,
  conversationId,
  useOpenActivity,
} from "./outside-fold-open";

type Projection = Pick<FoldedOutsideRows, "lines" | "targets">;

function replacementKeys(
  line: ActivityLine,
  { lines, targets }: Projection,
  choices: ActivityGroupOpenChoices,
  moves: Map<string, string>,
): void {
  // A newly discovered boundary may split the interval. The existing line
  // owns the choice, never every new line that received one of its parts.
  let destination = lines.has(line.id) ? line.id : undefined;
  for (const group of line.conversations) {
    const key = conversationId(line.id, group.id);
    const chosen = choices.openIds.has(key) || choices.closedIds.has(key);
    if (destination && !chosen) continue;
    for (const part of group.parts) {
      const next = targets.get(activityPartTargetKey(part));
      if (!next) continue;
      if (!destination) {
        destination = next.line;
        moves.set(line.id, destination);
      }
      if (next.line !== destination) continue;
      if (chosen && key !== next.conversation)
        moves.set(key, next.conversation);
      break;
    }
  }
}

// Move a choice, don't copy it. During a restream an earlier key can return
// after the person closed the line on its replacement key.
function moveChoices(
  state: ActivityGroupOpenState,
  moves: ReadonlyMap<string, string>,
): ActivityGroupOpenChoices {
  const openIds = new Set(state.openIds);
  const closedIds = new Set(state.closedIds);
  for (const [from, to] of moves) {
    if (openIds.delete(from) && !closedIds.has(to)) openIds.add(to);
    if (closedIds.delete(from) && !openIds.has(to)) closedIds.add(to);
  }
  return { openIds, closedIds };
}

export function useRetainActivity(
  store: StoreApi<ActivityGroupOpenState>,
  lines: FoldedOutsideRows["lines"],
  targets: FoldedOutsideRows["targets"],
  held: FoldedOutsideRows["rows"] | null,
): readonly string[] {
  const opened = useOpenActivity(store);
  const previous = useRef<FoldedOutsideRows["lines"] | null>(null);
  useLayoutEffect(() => {
    // Clicks still address the saved rows while their replacement is
    // incomplete. Leave those choices with the lines the person can see.
    if (held) {
      if (previous.current === null) {
        const saved = new Map<string, ActivityLine>();
        for (const row of held) {
          if (row.kind === "hydrated" && row.activity)
            saved.set(row.activity.line.id, row.activity.line);
        }
        previous.current = saved;
      }
      return;
    }
    const before = previous.current;
    previous.current = lines;
    if (!before || before === lines) return;
    const choices = store.getState();
    const moves = new Map<string, string>();
    for (const ids of [choices.openIds, choices.closedIds]) {
      for (const id of ids) {
        const line = before.get(id);
        if (!line || lines.get(id) === line) continue;
        replacementKeys(line, { lines, targets }, choices, moves);
      }
    }
    if (moves.size) store.setState(moveChoices(choices, moves));
  }, [held, lines, store, targets]);
  return opened;
}
