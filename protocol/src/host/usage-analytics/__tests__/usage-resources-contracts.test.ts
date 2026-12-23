import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

const entry = hostRpcRegistry["host.usage.sandboxResources"];
const contract = entry[1].versions[0].contract;
const gap = { avg: [null], peak: [null], sandboxes: [null] };
const response = {
  coverage: "unavailable",
  grain: "minute",
  at: [0],
  settledThroughMs: 0,
  asleep: [false],
  running: [null],
  cpuUsed: gap,
  cpuGiven: gap,
  memoryUsed: gap,
  memoryGiven: gap,
  diskUsed: gap,
  diskGiven: gap,
  keptAsleep: gap,
  diskRead: gap,
  diskWrite: gap,
  diskActivityMeasured: false,
  sandboxes: [],
};

describe("host.usage.sandboxResources@1.0", () => {
  it("is optional and carries the request and unavailable response", () => {
    const request = {
      scope: { kind: "sandbox", sandboxId: "sandbox-one" },
      fromAtMs: 0,
      toAtMs: 60_000,
      timezone: "UTC",
    };
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(contract.method);
    expect(entry[1].latestMinor).toBe(0);
    expect(contract.requestSchema.parse(request)).toEqual(request);
    expect(contract.responseSchema.parse(response)).toEqual(response);
    expect(
      contract.responseSchema.safeParse({ ...response, asleep: [] }).success,
    ).toBe(false);
    expect(
      contract.responseSchema.safeParse({ ...response, running: [] }).success,
    ).toBe(false);
  });
});
