/**
 * A window's connection to the server pool drops while a word it typed is
 * still in flight. The pool gives the window an editable copy on the new
 * connection, and then the stalled bytes of the old connection reach it. The
 * pool keeps, per window uuid, the highest number it gave an editable copy to,
 * and refuses a save from a connection with a lower one (`superseded`). The
 * window's pool transport, session and stream client are real; only the pool's
 * answers are scripted.
 */
import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { ArtifactStreamClient } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import {
  FakePoolEndpoint,
  type PoolEndpointSocket,
  type PoolTransportForTest,
  type PoolWireObserver,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

const ARTIFACT_ID = "spec-lineage";
const DOC_GUID = "lineage-guid";
const AUTHORITY_EPOCH = "lineage-epoch";
const WORD = "typed-once";

interface ClientSave {
  readonly socket: PoolEndpointSocket;
  readonly update: Uint8Array;
}

function lineageOf(socket: PoolEndpointSocket): { id: string; number: number } {
  const value = socket.opens.at(-1)?.windowLineageId;
  if (value === null || value === undefined) {
    throw new Error("the OPEN carried no window lineage");
  }
  const separator = value.lastIndexOf(".");
  return {
    id: value.slice(0, separator),
    number: Number(value.slice(separator + 1)),
  };
}

/**
 * The pool's rule: an editable copy raises the highest number given to its
 * uuid, and a save from a lower number is refused. Saves from a stalled
 * connection are held until `deliverStalled`.
 */
class ScriptedPool implements PoolWireObserver {
  readonly document = new Y.Doc();
  readonly saved: Uint8Array[] = [];
  readonly refused: string[] = [];
  private readonly highestGiven = new Map<string, number>();
  private readonly stalledSockets = new Set<PoolEndpointSocket>();
  private readonly stalled: ClientSave[] = [];

  onSubscribe(
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown>,
  ): void {
    if (json.method !== "artifact.subscribe") return;
    const { id, number } = lineageOf(socket);
    this.highestGiven.set(id, Math.max(this.highestGiven.get(id) ?? 0, number));
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: AUTHORITY_EPOCH,
      artifactId: ARTIFACT_ID,
      docGuid: DOC_GUID,
      stateVectorBase64: encodeDocStateVectorBase64(this.document),
    });
    socket.sendStreamFrame(
      streamId,
      frame,
      Y.encodeStateAsUpdate(this.document),
    );
  }

  onClientStreamFrame(
    socket: PoolEndpointSocket,
    _streamId: number,
    json: Record<string, unknown>,
    binary: Uint8Array | null,
  ): void {
    if (json.kind !== "applyUpdate" || binary === null) return;
    if (this.stalledSockets.has(socket)) {
      this.stalled.push({ socket, update: binary });
      return;
    }
    this.save({ socket, update: binary });
  }

  stall(socket: PoolEndpointSocket): void {
    this.stalledSockets.add(socket);
  }

  get stalledCount(): number {
    return this.stalled.length;
  }

  deliverStalled(): void {
    for (const save of this.stalled.splice(0)) this.save(save);
  }

  private save({ socket, update }: ClientSave): void {
    const { id, number } = lineageOf(socket);
    if (number < (this.highestGiven.get(id) ?? 0)) {
      this.refused.push("superseded");
      return;
    }
    this.saved.push(update);
    Y.applyUpdate(this.document, update);
  }
}

const open: PoolTransportForTest[] = [];
const clients: ArtifactStreamClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  for (const transport of open.splice(0)) transport.durableTransport.close();
});

describe("a window's connections to the server pool", () => {
  it("has a stalled save from the old connection refused, and its word saved once from the new one", async () => {
    const pool = new ScriptedPool();
    const endpoint = new FakePoolEndpoint("wss://pool-lineage.test/one", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    endpoint.observer = pool;
    const transport = endpoint.openTransport("lineage-user", () => ({
      identity: { userId: "lineage-user" },
      getBearerToken: () => "lineage-bearer",
    }));
    open.push(transport);

    const windowDoc = new Y.Doc();
    const client = new ArtifactStreamClient({
      wsStreamClient: transport.remoteTransport.streamClient,
      epicId: "epic-lineage",
      artifactId: ARTIFACT_ID,
      authorityEpoch: AUTHORITY_EPOCH,
      seedOfferProvider: () => null,
      callbacks: {
        onDoc: (_frame, bytes) => Y.applyUpdate(windowDoc, bytes),
        onDocUpdate: () => undefined,
        onDocAck: () => undefined,
        onAwareness: () => undefined,
        onUnavailable: () => undefined,
        onBodySync: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    clients.push(client);

    // Connection 1 gives the window its editable copy.
    await waitFor(() => expect(endpoint.sockets).toHaveLength(1));
    const first = endpoint.sockets[0];
    if (first === undefined) throw new Error("expected connection 1");
    await waitFor(() => expect(first.subscriptions).toHaveLength(1));

    // The window types a word. Its bytes stall on connection 1.
    pool.stall(first);
    const typed: Uint8Array[] = [];
    windowDoc.on("update", (update: Uint8Array) => typed.push(update));
    windowDoc.getText("body").insert(0, WORD);
    const word = typed[0];
    if (word === undefined) throw new Error("expected the typed update");
    client.applyUpdate(DOC_GUID, word);

    // Connection 1 drops with the word still in flight; connection 2 gets its copy.
    await waitFor(() => expect(pool.stalledCount).toBe(1));
    first.closeFromServer();
    await waitFor(() => expect(endpoint.sockets).toHaveLength(2));
    const second = endpoint.sockets[1];
    if (second === undefined) throw new Error("expected connection 2");
    await waitFor(() => expect(second.subscriptions).toHaveLength(1));

    // The window sends the same word again on connection 2, then the stalled
    // bytes of connection 1 reach the pool.
    client.applyUpdate(DOC_GUID, word);
    await waitFor(() => expect(pool.saved).toHaveLength(1));
    pool.deliverStalled();

    expect(pool.refused).toEqual(["superseded"]);
    expect(pool.saved).toHaveLength(1);
    expect(pool.document.getText("body").toString()).toBe(WORD);
  });
});
