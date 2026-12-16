import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { artifactIndexLaneServed } from "@/lib/registries/artifact-index-seam";

/**
 * A transport client whose negotiated state major (`null` before one is), the
 * state lane's support and the index lane's support are as named.
 */
function clientWith(
  stateMajor: number | null,
  stateSupport: StreamMethodSupport,
  lane: StreamMethodSupport,
): IHostStreamClient<HostStreamRpcRegistry> {
  fakeDurableStreamTransports().opener("host-a");
  const record = fakeDurableStreamTransports().records.at(-1);
  if (record === undefined) throw new Error("expected a transport");
  const client = record.wsStreamClient;
  vi.spyOn(client, "getMethodSchemaVersion").mockImplementation((method) =>
    method === "epic.state.subscribe" && stateMajor !== null
      ? { major: stateMajor, minor: 0 }
      : null,
  );
  vi.spyOn(client, "getMethodSupport").mockImplementation((method) =>
    method === "epic.index.subscribe" ? lane : stateSupport,
  );
  return client;
}

describe("artifactIndexLaneServed", () => {
  beforeEach(() => {
    resetFakeDurableStreamTransports();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is undecided until the state lane's version is negotiated, while the computer's support for it is not known", () => {
    expect(
      artifactIndexLaneServed(clientWith(null, "unknown", "supported")),
    ).toBeNull();
  });

  it("is false when the computer is known to refuse the state lane, as no version will be negotiated", () => {
    expect(
      artifactIndexLaneServed(clientWith(null, "unsupported", "supported")),
    ).toBe(false);
  });

  it("is false on the state major the app offers today, whatever the computer serves", () => {
    expect(
      artifactIndexLaneServed(clientWith(1, "supported", "supported")),
    ).toBe(false);
  });

  it("waits on a state major of 2 until the lane's support is known", () => {
    expect(
      artifactIndexLaneServed(clientWith(2, "supported", "unknown")),
    ).toBeNull();
  });

  it("serves a state major of 2 when the computer supports the lane", () => {
    expect(
      artifactIndexLaneServed(clientWith(2, "supported", "supported")),
    ).toBe(true);
  });

  it("does not serve a state major of 2 when the computer does not support the lane", () => {
    expect(
      artifactIndexLaneServed(clientWith(2, "supported", "unsupported")),
    ).toBe(false);
  });
});
