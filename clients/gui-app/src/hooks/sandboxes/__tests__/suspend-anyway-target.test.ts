import { describe, expect, it } from "vitest";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { suspendAnywayTarget } from "@/hooks/sandboxes/use-sandbox-operation";

const OPENED = sandboxSummaryFixture({ state: "awake" });

describe("what Suspend anyway may act on", () => {
  it.each([
    {
      read: "an unchanged list",
      listFailed: false,
      lastTransitionAt: OPENED.lastTransitionAt,
      answer: "the stretch awake it was opened on",
    },
    {
      read: "a failed list read",
      listFailed: true,
      lastTransitionAt: OPENED.lastTransitionAt,
      answer: "nothing",
    },
    {
      read: "a new stretch awake",
      listFailed: false,
      lastTransitionAt: OPENED.lastTransitionAt + 60_000,
      answer: "another stretch awake",
    },
  ])("answers $answer after $read", (row) => {
    const opened = suspendAnywayTarget({
      summary: OPENED,
      offered: true,
      listFailed: false,
    });
    const now = suspendAnywayTarget({
      summary: { ...OPENED, lastTransitionAt: row.lastTransitionAt },
      offered: true,
      listFailed: row.listFailed,
    });

    const sameStretch = now?.key === opened?.key;
    const stretch = sameStretch
      ? "the stretch awake it was opened on"
      : "another stretch awake";
    expect(now === null ? "nothing" : stretch).toBe(row.answer);
  });
});
