import { describe, expect, it } from "vitest";
import {
  traycerTaskTriggerParametersSchema,
  traycerTriggerParametersSchema,
  traycerWorkTriggerParametersSchema,
} from "@traycer/protocol/environment/traycer-trigger";

describe("traycerTriggerParametersSchema", () => {
  it.each([
    ["no parameters", {}],
    [
      "every parameter",
      {
        startedByMe: false,
        taskIds: ["task-1"],
        kinds: ["needs_action", "failure"],
        categories: ["task", "collaboration"],
        debounceMs: 0,
        maxWaitMs: 60000,
        throttleMs: 300000,
      },
    ],
    ["the tasks it started", { startedByMe: true }],
  ])("accepts %s", (_name, value) => {
    expect(traycerTriggerParametersSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["an empty list of tasks", { taskIds: [] }],
    ["a task without an id", { taskIds: [""] }],
    ["more than 64 tasks", { taskIds: Array(65).fill("task-1") }],
    [
      "the tasks it started with others",
      { startedByMe: true, taskIds: ["task-1"] },
    ],
    ["an unknown kind", { kinds: ["warning"] }],
    ["an unknown category", { categories: ["billing"] }],
    ["a negative time", { debounceMs: -1 }],
    ["a fractional time", { maxWaitMs: 1.5 }],
    ["an unknown key", { quietMs: 1000 }],
    ["a filter of work", { changes: ["delivered"] }],
  ])("refuses %s", (_name, value) => {
    expect(traycerTriggerParametersSchema.safeParse(value).success).toBe(false);
  });
});

describe("traycerWorkTriggerParametersSchema", () => {
  it.each([
    ["no parameters", {}],
    [
      "every parameter",
      {
        startedByMe: false,
        taskIds: ["task-1"],
        changes: ["delivered", "revised", "reported"],
        debounceMs: 0,
        maxWaitMs: 60000,
        throttleMs: 300000,
      },
    ],
    ["the tasks it started", { startedByMe: true }],
  ])("accepts %s", (_name, value) => {
    expect(traycerWorkTriggerParametersSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["an unknown change", { changes: ["started"] }],
    ["a filter of notifications", { kinds: ["failure"] }],
    ["an empty list of tasks", { taskIds: [] }],
    ["both ways at once", { startedByMe: true, taskIds: ["task-1"] }],
  ])("refuses %s", (_name, value) => {
    expect(traycerWorkTriggerParametersSchema.safeParse(value).success).toBe(
      false,
    );
  });
});

describe("traycerTaskTriggerParametersSchema", () => {
  it.each([
    ["no parameters", {}],
    ["the times", { debounceMs: 0, maxWaitMs: 1, throttleMs: 2 }],
  ])("accepts %s", (_name, value) => {
    expect(traycerTaskTriggerParametersSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["the tasks it started", { startedByMe: true }],
    ["chosen tasks", { taskIds: ["task-1"] }],
    ["a filter of work", { changes: ["delivered"] }],
    ["a negative time", { debounceMs: -1 }],
  ])("refuses %s", (_name, value) => {
    expect(traycerTaskTriggerParametersSchema.safeParse(value).success).toBe(
      false,
    );
  });
});
