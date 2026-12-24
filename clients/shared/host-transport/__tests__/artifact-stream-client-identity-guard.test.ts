/**
 * An artifact tile's open names the identity guard `artifact.subscribe@1.7`
 * requires, as `null`: an unguarded open, served as before.
 */
import { describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "../i-stream-session";
import { ArtifactStreamClient } from "../artifact-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { WsStreamClient } from "../ws-stream-client";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

type ParamsProvider = (onWireVersion: SchemaVersion | null) => unknown;

class StubSession implements IStreamSession {
  readonly close = vi.fn();
  sendClientFrame(): void {}
  onServerFrame(_handler: ServerFrameHandler): void {}
  onStatusChange(_handler: StatusChangeHandler): void {}
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }
  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}
}

function makeWsStreamClient(
  session: IStreamSession,
  onOpen: (paramsProvider: ParamsProvider) => void,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const client = new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    evidence: NO_TRANSPORT_EVIDENCE,
    endpoint: () => null,
    hostId: null,
    bearer: () => null,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    webSocketFactory: {
      create: () => {
        throw new Error("unexpected WebSocket creation");
      },
    },
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
  vi.spyOn(client, "subscribeWithParamsProvider").mockImplementation(
    (_method, paramsProvider) => {
      onOpen(paramsProvider);
      return session;
    },
  );
  return client;
}

function openArtifact(
  seedOfferProvider: ConstructorParameters<
    typeof ArtifactStreamClient
  >[0]["seedOfferProvider"],
): unknown {
  const providers: ParamsProvider[] = [];
  new ArtifactStreamClient({
    wsStreamClient: makeWsStreamClient(new StubSession(), (next) => {
      providers.push(next);
    }),
    epicId: "epic-1",
    artifactId: "artifact-1",
    authorityEpoch: "epoch-1",
    seedOfferProvider,
    callbacks: {
      onDoc: () => {},
      onDocUpdate: () => {},
      onDocAck: () => {},
      onAwareness: () => {},
      onUnavailable: () => {},
      onBodySync: () => {},
      onSessionRecords: () => {},
      onPlacedRefused: () => {},
      onConnectionStatus: () => {},
    },
  });
  const provider = providers[0];
  if (provider === undefined) throw new Error("the tile did not open a stream");
  return provider(null);
}

describe("ArtifactStreamClient open", () => {
  it("sends an unguarded identity guard on every tile open", () => {
    expect(openArtifact(() => null)).toEqual({
      epicId: "epic-1",
      artifactId: "artifact-1",
      authorityEpoch: "epoch-1",
      identityGuard: null,
    });
  });
});
