import { describe, expect, it } from "vitest";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type {
  SandboxOperation,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  followResume,
  resumePending,
  sentResume,
  type SeenResume,
} from "../resume";

const wake = (at: number) =>
  sandboxOperationFixture({
    at,
    cause: "wake",
    fromState: "suspended",
    state: "resuming",
    outcomeCause: undefined,
  });

const row = (
  state: SandboxSummary["state"],
  operation: SandboxOperation | null,
) => sandboxSummaryFixture({ state, operation });

/** What is left of `seen` after each list answer in turn. */
const follow = (
  seen: SeenResume | null,
  ...rows: readonly SandboxSummary[]
): SeenResume | null =>
  rows.reduce<SeenResume | null>(
    (held, next) => followResume(next, held),
    seen,
  );

describe("a Resume, until the sandbox's own host answers", () => {
  it("is pending from the list saying awake to the host's answer", () => {
    const awake = row("awake", wake(20));
    const seen = follow(
      sentResume(row("suspended", wake(10))),
      row("suspended", wake(10)),
      row("resuming", wake(20)),
      awake,
    );
    expect(resumePending(awake, seen)).toBe(true);
    expect(
      seen !== null && resumePending(awake, { ...seen, reported: true }),
    ).toBe(false);
  });

  it("is pending for a Resume someone else sent", () => {
    const awake = row("awake", wake(20));
    expect(
      resumePending(awake, follow(null, row("resuming", wake(20)), awake)),
    ).toBe(true);
  });

  it("is not pending for a sandbox that was already awake", () => {
    const awake = row("awake", wake(20));
    expect(resumePending(awake, follow(null, awake))).toBe(false);
  });

  it("ends when a later operation takes the sandbox", () => {
    const suspended = row(
      "suspended",
      sandboxOperationFixture({ at: 30, state: "suspending" }),
    );
    expect(follow(null, row("resuming", wake(20)), suspended)).toBeNull();
  });
});
