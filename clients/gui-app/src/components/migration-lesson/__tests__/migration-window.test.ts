import { describe, expect, it } from "vitest";
import { migrationWindow, type MigrationMoment } from "../migration-window";

const base: MigrationMoment = {
  migration: "idle",
  word: null,
  settled: false,
  waitIsOn: false,
  list: "on-its-way",
  lessonWasClosed: false,
  firstLaunchWindowIsOpen: false,
  gone: false,
  cannotLoad: false,
};

describe("migrationWindow", () => {
  it.each([
    [
      "not allowed even with a word and a wait on",
      { migration: "not-allowed", word: "expected", waitIsOn: true },
      null,
    ],
    [
      "running with expected",
      { migration: "running", word: "expected" },
      "wait",
    ],
    [
      "running while a wait is on",
      { migration: "running", waitIsOn: true },
      "wait",
    ],
    ["running before the wait begins", { migration: "running" }, null],
    ["idle before the current status settles", { waitIsOn: true }, "wait"],
    ["settled with no migration word", { settled: true, waitIsOn: true }, null],
    [
      "settled with expected or pending",
      { settled: true, waitIsOn: true, word: "pending" },
      "wait",
    ],
    [
      "due while the list is on its way",
      { settled: true, waitIsOn: true, word: "due" },
      "wait",
    ],
    [
      "due when the list failed",
      { settled: true, waitIsOn: true, word: "due", list: "failed" },
      null,
    ],
    [
      "due with a complete list",
      { settled: true, waitIsOn: true, word: "due", list: "whole" },
      "lesson",
    ],
    ["idle without a wait", {}, null],
    [
      "expected while the first-launch window is open",
      {
        migration: "running",
        word: "expected",
        firstLaunchWindowIsOpen: true,
      },
      null,
    ],
    [
      "an existing wait while the first-launch window is open",
      {
        migration: "running",
        waitIsOn: true,
        firstLaunchWindowIsOpen: true,
      },
      "wait",
    ],
    [
      "due after the lesson was closed",
      {
        settled: true,
        waitIsOn: true,
        word: "due",
        list: "whole",
        lessonWasClosed: true,
      },
      null,
    ],
    ["a task that is gone", { waitIsOn: true, gone: true }, null],
    [
      "a task that cannot be loaded",
      { waitIsOn: true, cannotLoad: true },
      null,
    ],
  ] as const)(
    "returns the expected window for %s",
    (_name, changes, expected) => {
      expect(migrationWindow({ ...base, ...changes })).toBe(expected);
    },
  );
});
