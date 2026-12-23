import { describe, expect, it } from "vitest";
import { newMigrationId } from "@traycer/protocol/config/data-migration-contracts";
import {
  handoffIdSchema,
  handoffRecordSchema,
  handoffRequestSchema,
  hostHandoffFailureReceiptSchema,
  windowsHostStopCommand,
} from "../windows-handoff-record";

describe("the commands that can be handed off", () => {
  it.each([
    "host restart",
    "host update",
    "host stop",
    "host uninstall",
    "host service uninstall",
    "host free-port-and-restart",
    "host install",
    "host ensure",
    "host apply",
  ])("includes %s", (command) => {
    expect(windowsHostStopCommand(command)).toBe(command);
  });

  it.each([
    "host status",
    "host start",
    "host service install",
    "host service start",
    "host service stop",
    "host service status",
    "host maintenance-lease",
    "host lifecycle set",
    "data migrate",
    "data recover",
    "cli upgrade",
    "",
  ])("leaves %j to run where it is", (command) => {
    expect(windowsHostStopCommand(command)).toBeNull();
  });
});

describe("the hand-off record", () => {
  const record = {
    request: {
      kind: "host",
      command: "host restart",
      args: ["host", "restart"],
      cwd: "C:\\work",
    },
    profile: "C:\\Users\\alice",
    dataRoot: "C:\\Users\\alice\\.traycer",
    slot: null,
    imageSha256: "a".repeat(64),
    callerPid: 4_242,
    callerStartIdentity: "133500000000000000",
  };

  it("accepts a well-formed record", () => {
    expect(handoffRecordSchema.parse(record)).toEqual(record);
  });

  it("ignores superseded fields from older records and receipts", () => {
    expect(handoffRecordSchema.parse({ ...record, mode: "exit" })).toEqual(
      record,
    );
    const receipt = {
      command: "host restart",
      message: "The command finished.",
      supersededDeadWorkerIds: ["123e4567-e89b-42d3-a456-426614174000"],
    };
    expect(hostHandoffFailureReceiptSchema.parse(receipt)).toEqual({
      command: receipt.command,
      message: receipt.message,
    });
  });

  it.each([
    { name: "a short image digest", change: { imageSha256: "abc" } },
    {
      name: "an uppercase image digest",
      change: { imageSha256: "A".repeat(64) },
    },
    {
      name: "a non-numeric caller incarnation",
      change: { callerStartIdentity: "x" },
    },
    { name: "a caller pid of zero", change: { callerPid: 0 } },
    {
      name: "a command that never stops the host",
      change: {
        request: {
          kind: "host",
          command: "host status",
          args: [],
          cwd: "C:\\",
        },
      },
    },
    {
      name: "a request carrying an unknown field",
      change: {
        request: {
          kind: "host",
          command: "host stop",
          args: [],
          cwd: "C:\\",
          token: "secret",
        },
      },
    },
  ])("refuses $name", ({ change }) => {
    expect(
      handoffRecordSchema.safeParse({ ...record, ...change }).success,
    ).toBe(false);
  });

  it("carries a move as its identity, revision and both digests, and nothing else", () => {
    const move = {
      kind: "move",
      id: newMigrationId(),
      revision: 3,
      acceptedDigest: null,
      plannedDigest: null,
    };

    expect(handoffRequestSchema.parse(move)).toEqual(move);
    expect(
      handoffRequestSchema.safeParse({ ...move, revision: 0 }).success,
    ).toBe(false);
    expect(
      handoffRequestSchema.safeParse({ ...move, acceptedDigest: "nope" })
        .success,
    ).toBe(false);
  });

  it("names its hand-off by a uuid only", () => {
    expect(
      handoffIdSchema.safeParse("123e4567-e89b-42d3-a456-426614174000").success,
    ).toBe(true);
    expect(handoffIdSchema.safeParse("..\\..\\evil").success).toBe(false);
  });
});

describe("the reduced hand-off status", () => {
  it("reads an accepted status without accepting command arguments", () => {
    const status = {
      kind: "accepted",
      command: "host restart",
      message: "Completion is unconfirmed.",
    };

    expect(hostHandoffFailureReceiptSchema.parse(status)).toEqual(status);
    expect(
      hostHandoffFailureReceiptSchema.parse({ ...status, args: ["--token"] }),
    ).toEqual(status);
  });
});
