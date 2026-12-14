import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  beginSandboxRead,
  heldSandboxWake,
  observeSandboxOperations,
  rememberSandboxOperation,
  sandboxReadBoundary,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

/** A press whose reply timed out, on a row resting since `at` 100. */
function heldTimedOutPress(
  client: QueryClient,
  verb: "start" | "resume",
  source: "stopped" | "suspended",
): SandboxSummary {
  const before = sandboxSummaryFixture({
    state: source,
    operation: sandboxOperationFixture({
      at: 100,
      fromState: "awake",
      state: source,
    }),
  });
  rememberSandboxOperation(client, "u1", before.id, {
    name: before.displayName,
    evidence: { verb, result: "unproved", cause: null },
    after: sandboxReadBoundary(),
    press: { previousAt: 100, source, mayHaveReached: true },
  });
  return before;
}

describe("an unconfirmed hold and a newer operation that settles without evidence", () => {
  it("ends when an older server rolls the wake back to stopped", () => {
    const client = new QueryClient();
    const before = heldTimedOutPress(client, "start", "stopped");
    const rolledBack = {
      ...before,
      failureCode: "boot-failed",
      operation: sandboxOperationFixture({
        at: 200,
        fromState: "stopped",
        state: "stopped",
        outcomeCause: "failure",
      }),
    };
    observeSandboxOperations(client, "u1", [rolledBack], beginSandboxRead());
    expect(heldSandboxWake(client, "u1", before.id)).toBeNull();
  });

  it("ends when the sandbox woke and idle-suspended before the next read", () => {
    const client = new QueryClient();
    const before = heldTimedOutPress(client, "resume", "suspended");
    const idle = {
      ...before,
      operation: sandboxOperationFixture({
        at: 900,
        fromState: "awake",
        state: "suspended",
        cause: "idle",
        outcomeCause: "idle",
        actor: null,
      }),
    };
    observeSandboxOperations(client, "u1", [idle], beginSandboxRead());
    expect(heldSandboxWake(client, "u1", before.id)).toBeNull();
  });

  it("ends a hold the server reported once another device's operation settles", () => {
    const client = new QueryClient();
    const unproved = sandboxSummaryFixture({
      state: "starting",
      operation: sandboxOperationFixture({
        at: 100,
        fromState: "stopped",
        state: "starting",
        evidence: { verb: "start", result: "unproved", cause: "machine" },
      }),
    });
    observeSandboxOperations(client, "u1", [unproved], beginSandboxRead());
    expect(heldSandboxWake(client, "u1", unproved.id)).not.toBeNull();
    const later = {
      ...unproved,
      state: "stopped" as const,
      operation: sandboxOperationFixture({
        at: 200,
        fromState: "awake",
        state: "stopped",
      }),
    };
    observeSandboxOperations(client, "u1", [later], beginSandboxRead());
    expect(heldSandboxWake(client, "u1", unproved.id)).toBeNull();
  });

  it("keeps a timed-out hold while the row still shows the operation before the press", () => {
    const client = new QueryClient();
    const before = heldTimedOutPress(client, "resume", "suspended");
    observeSandboxOperations(client, "u1", [before], beginSandboxRead());
    expect(heldSandboxWake(client, "u1", before.id)?.evidence).toEqual({
      verb: "resume",
      result: "unproved",
      cause: null,
    });
  });
});
