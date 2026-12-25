import { describe, expect, it } from "vitest";
import {
  SANDBOX_RESUME_SLOT_UNAVAILABLE,
  SANDBOX_RESUME_UNANSWERED,
  SANDBOX_START_SLOT_UNAVAILABLE,
  SANDBOX_START_UNANSWERED,
} from "@traycer/protocol/host/sandbox-control";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { wakeRefusalMessage } from "@/lib/sandboxes/staged-sandbox-run";

describe("wakeRefusalMessage", () => {
  it.each([
    ["stopped", SANDBOX_START_SLOT_UNAVAILABLE],
    ["suspended", SANDBOX_RESUME_SLOT_UNAVAILABLE],
  ] as const)(
    "distinguishes files still saving from plain no-room on a %s row (%s)",
    (state, failureCode) => {
      const saving = sandboxSummaryFixture({
        state,
        failureCode,
        operation: sandboxOperationFixture({
          state,
          outcomeCause: "failure",
          outcomeDetail: failureCode,
          filesStillSaving: true,
        }),
      });
      const plain = sandboxSummaryFixture({
        state,
        failureCode,
        operation: sandboxOperationFixture({
          state,
          outcomeCause: "failure",
          outcomeDetail: failureCode,
        }),
      });
      const olderServer = sandboxSummaryFixture({
        state,
        failureCode,
        operation: null,
      });

      expect(wakeRefusalMessage(failureCode, saving)).toBe(
        "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
      );
      expect(wakeRefusalMessage(failureCode, plain)).toBe(
        "No room to start this sandbox right now. Its files are safe.",
      );
      expect(wakeRefusalMessage(failureCode, olderServer)).toBe(
        "No room to start this sandbox right now. Its files are safe.",
      );
    },
  );

  it.each([
    ["stopped", SANDBOX_START_UNANSWERED],
    ["suspended", SANDBOX_RESUME_UNANSWERED],
  ] as const)(
    "reports an unanswered wake on a %s row (%s)",
    (state, failureCode) => {
      const resting = sandboxSummaryFixture({
        state,
        failureCode,
      });

      expect(wakeRefusalMessage(failureCode, resting)).toBe(
        "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
      );
    },
  );

  it("says nothing once the row no longer rests with that attempt's failure code", () => {
    expect(
      wakeRefusalMessage(
        SANDBOX_START_UNANSWERED,
        sandboxSummaryFixture({
          state: "awake",
          failureCode: SANDBOX_START_UNANSWERED,
        }),
      ),
    ).toBeNull();
    expect(
      wakeRefusalMessage(
        SANDBOX_START_UNANSWERED,
        sandboxSummaryFixture({
          state: "stopped",
          failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
        }),
      ),
    ).toBeNull();
  });
});
