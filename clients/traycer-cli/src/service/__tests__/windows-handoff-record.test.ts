import { describe, expect, it } from "vitest";
import { newMigrationId } from "@traycer/protocol/config/data-migration-contracts";
import {
  handoffIdSchema,
  handoffOutcomeReceiptSchema,
  handoffOutcomeSchema,
  handoffRecordSchema,
  handoffRequestSchema,
  hostHandoffFailureReceiptSchema,
  windowsHandoffErrorOutcome,
  windowsHostStopCommand,
} from "../windows-handoff-record";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";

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
    mode: "exit",
  };

  it("accepts a well-formed record", () => {
    expect(handoffRecordSchema.parse(record)).toEqual(record);
  });

  it.each([
    { name: "an unknown field", change: { extra: true } },
    { name: "an unknown mode", change: { mode: "later" } },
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

describe("the worker's outcome and receipt", () => {
  it("turns a typed error into an outcome that keeps its code, message and exit code", () => {
    const outcome = windowsHandoffErrorOutcome(
      cliError({
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "The host has work in progress.",
        details: { reason: "terminal" },
        exitCode: 3,
      }),
    );

    expect(outcome).toEqual({
      exitCode: 3,
      error: {
        code: CLI_ERROR_CODES.HOST_BUSY,
        message: "The host has work in progress.",
        details: { reason: "terminal" },
      },
      data: null,
      text: [],
    });
    expect(handoffOutcomeSchema.parse(outcome)).toEqual(outcome);
  });

  it("refuses an outcome with a negative exit code or an unknown error code", () => {
    const outcome = { exitCode: 0, error: null, data: null, text: [] };

    expect(
      handoffOutcomeSchema.safeParse({ ...outcome, exitCode: -1 }).success,
    ).toBe(false);
    expect(
      handoffOutcomeSchema.safeParse({
        ...outcome,
        error: { code: "E_MADE_UP", message: "x", details: null },
      }).success,
    ).toBe(false);
  });

  describe("the worker's receipt", () => {
    const outcome = { exitCode: 0, error: null, data: null, text: [] };

    it.each([
      ["outside-slot", true],
      ["outside-slot", false],
      ["no-live-slot", null],
    ] as const)(
      "carries the ancestry verdict %s and the job diagnostic %s with the result",
      (workerAncestry, workerInJob) => {
        const receipt = { ...outcome, workerAncestry, workerInJob };

        expect(handoffOutcomeReceiptSchema.parse(receipt)).toEqual(receipt);
      },
    );

    it.each([
      { name: "an unknown verdict", extra: { workerAncestry: "anywhere" } },
      { name: "a non-boolean job diagnostic", extra: { workerInJob: "yes" } },
      { name: "a field it does not define", extra: { argv: ["--token"] } },
    ])("refuses $name", ({ extra }) => {
      expect(
        handoffOutcomeReceiptSchema.safeParse({
          ...outcome,
          workerAncestry: "outside-slot",
          workerInJob: null,
          ...extra,
        }).success,
      ).toBe(false);
    });

    it("needs both diagnostics: a bare outcome is not a receipt", () => {
      expect(handoffOutcomeReceiptSchema.safeParse(outcome).success).toBe(
        false,
      );
    });
  });

  it("reads a legacy failure receipt and rejects command arguments", () => {
    expect(
      hostHandoffFailureReceiptSchema.parse({
        command: "host stop",
        message: "busy",
      }),
    ).toEqual({ command: "host stop", message: "busy" });
    expect(
      hostHandoffFailureReceiptSchema.safeParse({
        command: "host stop",
        message: "busy",
        argv: ["--token", "x"],
      }).success,
    ).toBe(false);
  });
});
