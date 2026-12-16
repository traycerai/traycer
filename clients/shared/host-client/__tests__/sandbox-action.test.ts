import { describe, expect, it, vi } from "vitest";
import {
  sandboxSummarySchema,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { releaseSandboxAction, type SandboxAction } from "../sandbox-action";

/**
 * The one gate an action that a sandbox wake authorized passes before it is
 * released: the original action's scope, the caller's own `current()`, an
 * unexpired action, the exact operation, a ready row and no queue.
 */

const OPERATION_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
const OPERATION_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";

function row(overrides: Record<string, unknown>): SandboxSummary {
  return sandboxSummarySchema.parse({
    id: "sbx_1",
    hostId: "host-1",
    kind: "agent",
    provider: "firecracker",
    region: "us-east",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "build-box",
    state: "awake",
    frozen: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1_791_000_000_000,
    lastTransitionAt: 1_791_000_010_000,
    lastActivityAt: null,
    destroyedAt: null,
    priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
    environmentId: "env-1",
    guestConfigured: true,
    ...overrides,
  });
}

const named = (overrides: Record<string, unknown>): SandboxSummary =>
  row({ wakeOperationId: OPERATION_A, ...overrides });

function action(overrides: Partial<SandboxAction>): SandboxAction {
  return {
    sandboxId: "sbx_1",
    hostId: "host-1",
    environmentId: "env-1",
    operationId: OPERATION_A,
    current: () => true,
    ...overrides,
  };
}

describe("releaseSandboxAction", () => {
  it("releases an exactly matching named wake, once the row is ready and unqueued", () => {
    expect(releaseSandboxAction(action({}), named({}))).toBe(true);
  });

  it.each([
    { name: "an unknown (null) action", given: null },
    { name: "an unknown (undefined) action", given: undefined },
  ])("never releases $name, whatever the row", ({ given }) => {
    expect(releaseSandboxAction(given, named({}))).toBe(false);
    expect(releaseSandboxAction(given, row({}))).toBe(false);
  });

  it.each([
    { name: "no row", given: null },
    { name: "an unlisted row", given: undefined },
  ])("never releases a named action against $name", ({ given }) => {
    expect(releaseSandboxAction(action({}), given)).toBe(false);
  });

  describe("the operation", () => {
    it.each([
      {
        name: "a named action and a replacement B",
        given: action({}),
        found: named({ wakeOperationId: OPERATION_B }),
        expected: false,
      },
      {
        name: "a named action and a row that lost its identity",
        given: action({}),
        found: row({}),
        expected: false,
      },
      {
        name: "a bare action and a bare row",
        given: action({ operationId: undefined }),
        found: row({}),
        expected: true,
      },
      {
        name: "a bare action and a row that now names a wake",
        given: action({ operationId: undefined }),
        found: named({}),
        expected: false,
      },
    ])("answers $expected for $name", ({ given, found, expected }) => {
      expect(releaseSandboxAction(given, found)).toBe(expected);
    });
  });

  describe("the scope", () => {
    it.each([
      { name: "another sandbox", found: named({ id: "sbx_2" }) },
      { name: "another host", found: named({ hostId: "host-2" }) },
      {
        name: "another environment",
        found: named({ environmentId: "env-2" }),
      },
    ])("never releases for $name", ({ found }) => {
      expect(releaseSandboxAction(action({}), found)).toBe(false);
    });

    it("does not constrain the environment when the action names none", () => {
      expect(
        releaseSandboxAction(
          action({ environmentId: undefined }),
          named({ environmentId: "env-2" }),
        ),
      ).toBe(true);
    });
  });

  describe("the caller's own account, session and continuity", () => {
    it("never releases once current() turns false, and asks it", () => {
      const current = vi.fn(() => false);

      expect(releaseSandboxAction(action({ current }), named({}))).toBe(false);
      expect(current).toHaveBeenCalled();
    });

    it.each([
      { name: "expired", expired: () => true, expected: false },
      { name: "not yet expired", expired: () => false, expected: true },
    ])("answers $expected for an action $name", ({ expired, expected }) => {
      expect(releaseSandboxAction(action({ expired }), named({}))).toBe(
        expected,
      );
    });
  });

  describe("readiness", () => {
    it.each([
      {
        name: "a guest that explicitly failed",
        found: { guestConfigured: false },
      },
      { name: "a frozen row", found: { frozen: true } },
      { name: "a resting row", found: { state: "stopped" } },
      { name: "a suspended row", found: { state: "suspended" } },
      { name: "a row still starting", found: { state: "starting" } },
      {
        name: "a row still queued for capacity",
        found: {
          capacityWait: { operationId: OPERATION_A, since: 1_791_000_020_000 },
        },
      },
    ])("never releases $name", ({ found }) => {
      expect(releaseSandboxAction(action({}), named(found))).toBe(false);
    });

    it.each([null, undefined])(
      "reads an unknown guest verdict (%s) as ready",
      (guestConfigured) => {
        expect(
          releaseSandboxAction(action({}), named({ guestConfigured })),
        ).toBe(true);
      },
    );
  });
});
