/**
 * `traycer metrics publish`: the request it builds from flags or stdin, what it
 * refuses before any host call, and the agent-session refusal. The host call is
 * the only thing mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMetricsPublishCommand } from "../metrics-publish";
import type { MetricsPublishFlags } from "../metrics-publish";
import { callHostRpcWithDispatch } from "../../internal/host-rpc";
import { noopLogger } from "../../logger";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";

vi.mock("../../internal/host-rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    callHostRpcWithDispatch: vi.fn(),
  };
});

const rpcMock = vi.mocked(callHostRpcWithDispatch);

const SHELL_EPIC = "epic-shell-1";

function makeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: noopLogger,
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

const FLAGS: MetricsPublishFlags = {
  metric: "tickets.triaged",
  metricVersion: "2",
  key: "PAY-123/triage",
  value: "3",
  denominator: null,
  labels: [],
  occurredAt: "1700000000000",
};

function publishFlags(over: Partial<MetricsPublishFlags>) {
  return buildMetricsPublishCommand({
    input: { kind: "flags", flags: { ...FLAGS, ...over } },
  })(makeCtx());
}

function publishStdin(text: string) {
  return buildMetricsPublishCommand({
    input: { kind: "stdin", readStdin: async () => text },
  })(makeCtx());
}

async function rejection(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof CliError)) throw new Error("expected a CliError");
  return error;
}

async function expectInvalid(promise: Promise<unknown>): Promise<CliError> {
  const error = await rejection(promise);
  expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
  expect(rpcMock).not.toHaveBeenCalled();
  return error;
}

function sentObservations(): readonly unknown[] {
  const request: unknown = rpcMock.mock.calls[0]?.[1];
  if (
    typeof request !== "object" ||
    request === null ||
    !("observations" in request) ||
    !Array.isArray(request.observations)
  ) {
    throw new Error("no publish request was sent");
  }
  return request.observations;
}

beforeEach(() => {
  rpcMock.mockReset();
  rpcMock.mockResolvedValue({ outcomes: ["applied"] });
  vi.stubEnv("TRAYCER_SHELL_EPIC_ID", SHELL_EPIC);
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  vi.stubEnv("TRAYCER_EPIC_ID", "");
  vi.stubEnv("TRAYCER_AGENT_SESSION_CAPABILITY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("metrics publish with flags", () => {
  it("sends one observation for the shell's task through the person's sign-in, requiring host.factory.metrics.publish 1.0", async () => {
    const result = await publishFlags({
      denominator: "4",
      labels: ["area=billing"],
    });

    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith(
      "host.factory.metrics.publish",
      {
        epicId: SHELL_EPIC,
        observations: [
          {
            name: "tickets.triaged",
            version: 2,
            key: "PAY-123/triage",
            value: 3,
            denominator: 4,
            labels: [{ key: "area", value: "billing" }],
            occurredAt: 1_700_000_000_000,
          },
        ],
      },
      expect.objectContaining({
        requiredHostMethodVersion: {
          method: "host.factory.metrics.publish",
          version: { major: 1, minor: 0 },
        },
      }),
    );
    expect(result.exitCode).toBe(0);
  });

  it("sends a null denominator when none is given", async () => {
    await publishFlags({});

    expect(sentObservations()).toEqual([
      expect.objectContaining({ denominator: null, labels: [] }),
    ]);
  });

  it("splits a label at its first '='", async () => {
    await publishFlags({ labels: ["area=a=b"] });

    expect(sentObservations()).toEqual([
      expect.objectContaining({ labels: [{ key: "area", value: "a=b" }] }),
    ]);
  });

  it("takes --occurred-at as epoch milliseconds or an ISO time", async () => {
    await publishFlags({ occurredAt: "1700000000000" });
    await publishFlags({ occurredAt: "2023-11-14T22:13:20.000Z" });

    expect(rpcMock.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({
        observations: [
          expect.objectContaining({ occurredAt: 1_700_000_000_000 }),
        ],
      }),
      expect.objectContaining({
        observations: [
          expect.objectContaining({ occurredAt: 1_700_000_000_000 }),
        ],
      }),
    ]);
  });

  it("reports the applied count, and names a replayed observation as counted once", async () => {
    rpcMock.mockResolvedValue({ outcomes: ["applied", "replayed"] });

    const result = await publishStdin(
      JSON.stringify([
        { name: "m", version: 1, key: "a", value: 1, occurredAt: 1 },
        { name: "m", version: 1, key: "b", value: 1, occurredAt: 1 },
      ]),
    );

    expect(result.data).toEqual({
      applied: 1,
      replayed: 1,
      outcomes: ["applied", "replayed"],
    });
    expect(result.human).toContain("Published 1 observation");
    expect(result.human).toContain("1 already recorded under the same key");
  });

  describe("is refused before any host call", () => {
    it.each([
      ["TRAYCER_AGENT_ID", "agent-1"],
      ["TRAYCER_EPIC_ID", "epic-1"],
      ["TRAYCER_AGENT_SESSION_CAPABILITY", "capability-token"],
    ])("in an agent session (%s set)", async (name, value) => {
      vi.stubEnv(name, value);

      const error = await expectInvalid(publishFlags({}));

      expect(error.message).toContain("traycer_custom_metrics");
    });

    it("outside a shell Traycer started (no TRAYCER_SHELL_EPIC_ID)", async () => {
      vi.stubEnv("TRAYCER_SHELL_EPIC_ID", "");

      const error = await expectInvalid(publishFlags({}));

      expect(error.message).toContain("TRAYCER_SHELL_EPIC_ID");
    });

    it.each([
      ["a fractional --metric-version", { metricVersion: "1.5" }],
      ["a non-numeric --value", { value: "abc" }],
      ["an empty --value", { value: "" }],
      ["a non-numeric --denominator", { denominator: "x" }],
      ["a --label with no '='", { labels: ["area"] }],
      ["a --label with no key", { labels: ["=x"] }],
      ["a --label with no value", { labels: ["x="] }],
      ["an ambiguous --occurred-at", { occurredAt: "01/02/2026" }],
    ] as const)("for %s", async (_label, over) => {
      await expectInvalid(publishFlags(over));
    });
  });
});

describe("metrics publish with --stdin", () => {
  const ONE = {
    name: "tickets.triaged",
    version: 1,
    key: "PAY-1",
    value: 2,
    occurredAt: 1_700_000_000_000,
  };

  it("takes one object, filling a missing denominator and labels", async () => {
    await publishStdin(JSON.stringify(ONE));

    expect(rpcMock).toHaveBeenCalledWith(
      "host.factory.metrics.publish",
      {
        epicId: SHELL_EPIC,
        observations: [{ ...ONE, denominator: null, labels: [] }],
      },
      expect.anything(),
    );
  });

  it("takes an array", async () => {
    rpcMock.mockResolvedValue({ outcomes: ["applied", "applied"] });

    await publishStdin(JSON.stringify([ONE, { ...ONE, key: "PAY-2" }]));

    expect(
      sentObservations().map((entry) => Reflect.get(Object(entry), "key")),
    ).toEqual(["PAY-1", "PAY-2"]);
  });

  it("takes an { observations } wrapper", async () => {
    await publishStdin(JSON.stringify({ observations: [ONE] }));

    expect(sentObservations()).toHaveLength(1);
  });

  it("turns a labels object into key/value pairs, and an ISO occurredAt into milliseconds", async () => {
    await publishStdin(
      JSON.stringify({
        ...ONE,
        labels: { area: "billing", tier: "1" },
        occurredAt: "2023-11-14T22:13:20.000Z",
        denominator: 5,
      }),
    );

    expect(sentObservations()).toEqual([
      {
        ...ONE,
        labels: [
          { key: "area", value: "billing" },
          { key: "tier", value: "1" },
        ],
        occurredAt: 1_700_000_000_000,
        denominator: 5,
      },
    ]);
  });

  describe("is refused before any host call", () => {
    it.each([
      [
        "a missing occurredAt",
        JSON.stringify({ name: "m", version: 1, key: "k", value: 1 }),
      ],
      [
        "a wrapper with an extra key",
        JSON.stringify({ observations: [ONE], extra: true }),
      ],
      ["invalid JSON", "{not json"],
      ["a non-object entry", JSON.stringify([7])],
      ["no observations", JSON.stringify([])],
      [
        "101 observations",
        JSON.stringify(
          Array.from({ length: 101 }, (_, index) => ({
            ...ONE,
            key: `k-${String(index)}`,
          })),
        ),
      ],
      [
        "a repeated name, version and key",
        JSON.stringify([ONE, { ...ONE, value: 9 }]),
      ],
      ["an unknown field", JSON.stringify({ ...ONE, color: "red" })],
    ])("for %s", async (_label, text) => {
      await expectInvalid(publishStdin(text));
    });
  });
});
