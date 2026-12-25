import { describe, expect, it } from "vitest";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import type { IHostStreamClient } from "../host-stream-client";
import type { StreamFrameEnvelope } from "../i-stream-session";
import { ProvidersChangedStreamClient } from "../providers-changed-stream-client";

const STATUS_CHANGED: StreamFrameEnvelope = {
  kind: "environmentStatusChanged",
  hasBinaryPayload: false,
};

function openOver(wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>): {
  readonly client: ProvidersChangedStreamClient;
  readonly heard: readonly string[];
} {
  const heard: string[] = [];
  const client = new ProvidersChangedStreamClient({
    wsStreamClient,
    onChanged: (providerId) => heard.push(providerId),
    onEnvironmentStatusChanged: () => heard.push("status changed"),
    onConnectionStatus: (status) => heard.push(status),
  });
  return { client, heard };
}

describe("ProvidersChangedStreamClient", () => {
  it("tells a changed provider from a changed settings status", () => {
    const transport = new FakeStreamClient(true);
    const { client, heard } = openOver(transport);

    transport.sessions[0].emit(
      { kind: "changed", providerId: "codex", hasBinaryPayload: false },
      null,
    );
    transport.sessions[0].emit(STATUS_CHANGED, null);

    expect(heard).toEqual(["open", "codex", "status changed"]);
    client.close();
  });

  it("ignores a frame that carries a binary payload, a pong and an unknown kind", () => {
    const transport = new FakeStreamClient(true);
    const { client, heard } = openOver(transport);

    transport.sessions[0].emit(STATUS_CHANGED, new Uint8Array([1]));
    transport.sessions[0].emit({ kind: "pong", hasBinaryPayload: false }, null);
    transport.sessions[0].emit(
      { kind: "somethingLater", hasBinaryPayload: false },
      null,
    );

    expect(heard).toEqual(["open"]);
    client.close();
  });

  // A stream on the shared connection has no acknowledgement of its own: it
  // opens with the host's first frame.
  it("hears the host's first word on the shared connection after the stream it opens", () => {
    const stream = new LogicalStream({
      streamId: 1,
      method: "providers.changed",
      paramsProvider: () => ({}),
      schemaVersion: { major: 1, minor: 3 },
      requiredSchemaVersion: null,
      qos: QosClass.INTERACTIVE,
      port: {
        sendStreamFrame: () => undefined,
        closeStream: () => undefined,
        requestSessionReconnect: () => undefined,
        streamOutboundDebtBytes: () => 0,
      },
    });
    const transport = Object.assign(new FakeStreamClient(false), {
      subscribe: () => stream,
    });
    const { client, heard } = openOver(transport);

    stream.deliverServerFrame(STATUS_CHANGED, null);

    expect(heard).toEqual(["open", "status changed"]);
    client.close();
  });
});
