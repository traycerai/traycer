import { describe, expect, it } from "vitest";
import { traycerTriggerParametersSchema } from "@traycer/protocol/environment/traycer-trigger";

describe("traycerTriggerParametersSchema", () => {
  it.each([
    ["no parameters", {}],
    [
      "every parameter",
      {
        kinds: ["needs_action", "failure"],
        categories: ["task", "collaboration"],
        debounceMs: 0,
        maxWaitMs: 60000,
        throttleMs: 300000,
      },
    ],
  ])("accepts %s", (_name, value) => {
    expect(traycerTriggerParametersSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["an unknown kind", { kinds: ["warning"] }],
    ["an unknown category", { categories: ["billing"] }],
    ["a negative time", { debounceMs: -1 }],
    ["a fractional time", { maxWaitMs: 1.5 }],
    ["an unknown key", { quietMs: 1000 }],
  ])("refuses %s", (_name, value) => {
    expect(traycerTriggerParametersSchema.safeParse(value).success).toBe(false);
  });
});
