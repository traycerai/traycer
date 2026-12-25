import { describe, expect, it } from "vitest";
import {
  focusedRows,
  indexedRowIds,
  TURN_STEPS,
  type TurnStep,
} from "@/components/chat/__tests__/focused-index-turn-fixture";
import {
  buildPinnedTodoRenderState,
  type PinnedTodoSnapshot,
} from "@/components/chat/chat-pinned-todos";

/** The host's pinned todo: a running turn is not in it until it ends. */
function hostTodo(step: TurnStep): PinnedTodoSnapshot | null {
  return step.activeTurnId === null
    ? buildPinnedTodoRenderState(step.detailed, { kind: "derive" }).todo
    : null;
}

/** The list at each step, as its item's text and status. */
const EXPECTED = [
  null,
  null,
  null,
  ["Ship the fix:pending"],
  ["Ship the fix:in_progress"],
  ["Ship the fix:in_progress"],
  ["Ship the fix:pending", "Test the fix:pending", "Note the fix:pending"],
  ["Ship the fix:pending", "Test the fix:pending", "Note the fix:pending"],
  ["Ship the fix:in_progress"],
];

describe("the pinned todo over a Focused index", () => {
  it.each(TURN_STEPS.map((step, at) => ({ ...step, expected: EXPECTED[at] })))(
    "answers as over every row when $name",
    (step) => {
      const todo = hostTodo(step);
      const pinned = (rows: TurnStep["detailed"]) =>
        buildPinnedTodoRenderState(rows, {
          kind: "host",
          todo,
          taskItems: todo?.items ?? [],
          activeTurnId: step.activeTurnId,
        }).todo;
      const detailed = pinned(step.detailed);
      expect(
        detailed?.items.map((item) => `${item.text}:${item.status}`) ?? null,
      ).toEqual(step.expected);
      const focused = focusedRows(step);
      expect(pinned(focused.rows)).toEqual(detailed);
      // A running turn's record is still written to, so its rows stay seated.
      if (step.activeTurnId !== null) {
        expect(focused.seated).toEqual(indexedRowIds(step));
      }
    },
  );
});
