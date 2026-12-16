import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { artifactIndexLaneServed } from "@/lib/registries/artifact-index-seam";

/** A transport client whose state major and index lane support are as named. */
function clientWith(
  stateMajor: number | null,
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
    method === "epic.index.subscribe" ? lane : "unsupported",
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

  it("is undecided until the state lane's version is negotiated", () => {
    expect(artifactIndexLaneServed(clientWith(null, "supported"))).toBeNull();
  });

  it("is false on the state major the app offers today, whatever the computer serves", () => {
    expect(artifactIndexLaneServed(clientWith(1, "supported"))).toBe(false);
  });

  it("waits on a state major of 2 until the lane's support is known", () => {
    expect(artifactIndexLaneServed(clientWith(2, "unknown"))).toBeNull();
  });

  it("serves a state major of 2 when the computer supports the lane", () => {
    expect(artifactIndexLaneServed(clientWith(2, "supported"))).toBe(true);
  });

  it("does not serve a state major of 2 when the computer does not support the lane", () => {
    expect(artifactIndexLaneServed(clientWith(2, "unsupported"))).toBe(false);
  });
});
