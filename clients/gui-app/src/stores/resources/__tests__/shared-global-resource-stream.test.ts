import { describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { ResourcesStreamCallbacks } from "@traycer-clients/shared/host-transport/resources-stream-client";
import { acquireSharedGlobalResourceStream } from "../shared-global-resource-stream";

function callbacks(): ResourcesStreamCallbacks {
  return {
    onSnapshot: vi.fn(),
    onUpdate: vi.fn(),
    onConnectionStatus: vi.fn(),
    onScopeSupport: vi.fn(),
  };
}

describe("shared global resource stream", () => {
  it("keeps the first open after an auth redial and rebuilds once after a real drop", () => {
    const client = new FakeStreamClient(false);
    const first = acquireSharedGlobalResourceStream(
      client,
      "host-a",
      callbacks(),
    );
    const second = acquireSharedGlobalResourceStream(
      client,
      "host-a",
      callbacks(),
    );
    try {
      first.setDemand("interactive");
      const initial = client.sessions[0];
      initial.negotiatedSchemaVersion = { major: 1, minor: 5 };
      initial.emitStatus("reconnecting");
      initial.emitStatus("open");
      expect(client.sessions).toHaveLength(1);
      expect(initial.closed).toBe(false);
      expect(initial.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
      ]);

      initial.emitStatus("reconnecting");
      initial.emitStatus("open");
      expect(client.sessions).toHaveLength(2);
      expect(initial.closed).toBe(true);
      const replacement = client.sessions[1];
      replacement.negotiatedSchemaVersion = { major: 1, minor: 5 };
      replacement.emitStatus("open");
      expect(replacement.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
      ]);
      first.close();
      expect(replacement.framesOfKind("setDemand")).toEqual([
        { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
        { kind: "setDemand", demand: "background", hasBinaryPayload: false },
      ]);
      expect(replacement.closed).toBe(false);
      second.close();
      expect(replacement.closed).toBe(true);
    } finally {
      first.close();
      second.close();
    }
  });
});
