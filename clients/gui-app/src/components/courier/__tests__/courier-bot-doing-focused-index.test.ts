import { describe, expect, it } from "vitest";
import {
  focusedRows,
  TURN_STEPS,
} from "@/components/chat/__tests__/focused-index-turn-fixture";
import {
  courierBotDoing,
  type CourierBotDoing,
} from "@/components/courier/courier-bot-doing";

const EXPECTED: readonly CourierBotDoing[] = [
  "creatingWorktree",
  "settingUpWorktree",
  "runningCommand",
  "working",
  "working",
  "runningCommand",
  "working",
];

describe("the working line over a Focused index", () => {
  it.each(TURN_STEPS.map((step, at) => ({ ...step, expected: EXPECTED[at] })))(
    "answers as over every row when $name",
    (step) => {
      const doing = (rows: typeof step.detailed) =>
        courierBotDoing(rows, step.activeTurnId, () => "agent");
      expect(doing(step.detailed)).toBe(step.expected);
      expect(doing(focusedRows(step))).toBe(step.expected);
    },
  );
});
