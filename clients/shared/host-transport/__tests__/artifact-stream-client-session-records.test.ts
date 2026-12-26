import { describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  artifactSubscribeClientFrameSchemaV17,
  artifactSubscribeClientFrameSchemaV18,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  ArtifactStreamClient,
  type ArtifactPlacedRefusedFrame,
  type ArtifactSessionRecordsFrame,
} from "../artifact-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "../i-stream-session";
import { WsStreamClient } from "../ws-stream-client";

const ARTIFACT_ID = "artifact-1";

/** A connection that agreed on `minor`, with what the client sent on it. */
function connect(minor: number) {
  const handlers: {
    frame: ServerFrameHandler;
    status: StatusChangeHandler;
  } = { frame: () => undefined, status: () => undefined };
  const sent: unknown[] = [];
  const session: IStreamSession = {
    close: () => undefined,
    sendClientFrame: (frame) => {
      sent.push(frame);
    },
    onServerFrame: (handler) => {
      handlers.frame = handler;
    },
    onStatusChange: (handler) => {
      handlers.status = handler;
    },
    getNegotiatedSchemaVersion: () => ({ major: 1, minor }),
    hasSentOpenRequest: () => true,
    requestReconnect: () => undefined,
  };
  const wsStreamClient = new WsStreamClient({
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
  vi.spyOn(wsStreamClient, "subscribeWithParamsProvider").mockReturnValue(
    session,
  );
  const answers: ArtifactSessionRecordsFrame[] = [];
  const refusals: ArtifactPlacedRefusedFrame[] = [];
  const client = new ArtifactStreamClient({
    wsStreamClient,
    epicId: "epic-1",
    artifactId: ARTIFACT_ID,
    authorityEpoch: "epoch-1",
    seedOfferProvider: () => null,
    callbacks: {
      onDoc: () => {},
      onDocUpdate: () => {},
      onDocAck: () => {},
      onAwareness: () => {},
      onUnavailable: () => {},
      onBodySync: () => {},
      onSessionRecords: (frame) => {
        answers.push(frame);
      },
      onPlacedRefused: (frame) => {
        refusals.push(frame);
      },
      onConnectionStatus: () => {},
    },
  });
  return {
    client,
    handlers,
    sent,
    answers,
    refusals,
    downgrade: () => {
      minor = 7;
    },
  };
}

describe("ArtifactStreamClient - session records", () => {
  it("asks an open connection that knows the question", () => {
    const { client, handlers, sent } = connect(7);
    handlers.status("open", null, null, null);

    expect(
      client.needSessionRecords("served", "question-1", ["typed"], 4),
    ).toBe(true);
    expect(sent).toHaveLength(1);
    expect(artifactSubscribeClientFrameSchemaV17.parse(sent[0])).toEqual({
      kind: "needSessionRecords",
      artifactId: ARTIFACT_ID,
      docGuid: "served",
      requestId: "question-1",
      sessions: ["typed"],
      hasBinaryPayload: false,
    });
  });

  it.each([4, undefined])(
    "names the version from before the held edits, where there is one (%s)",
    (heldSince) => {
      const { client, handlers, sent } = connect(8);
      handlers.status("open", null, null, null);
      client.needSessionRecords("served", "question-1", ["typed"], heldSince);
      expect(artifactSubscribeClientFrameSchemaV18.parse(sent[0])).toEqual({
        kind: "needSessionRecords",
        artifactId: ARTIFACT_ID,
        docGuid: "served",
        requestId: "question-1",
        sessions: ["typed"],
        ...(heldSince === undefined ? {} : { heldSince }),
        hasBinaryPayload: false,
      });
    },
  );

  it("sends nothing to a host that does not know the question, or before the connection is open", () => {
    const older = connect(6);
    older.handlers.status("open", null, null, null);
    const opening = connect(7);

    for (const { client, sent } of [older, opening]) {
      expect(
        client.needSessionRecords("served", "question-1", ["typed"], 4),
      ).toBe(false);
      expect(sent).toEqual([]);
    }
  });

  it("hands on the answer for its own artifact, an unreadable entry as null", () => {
    const { handlers, answers } = connect(7);
    handlers.status("open", null, null, null);
    const answer = {
      kind: "sessionRecords",
      authorityEpoch: "epoch-1",
      artifactId: ARTIFACT_ID,
      docGuid: "served",
      requestId: "question-1",
      records: [
        { result: "record", docGuid: "typed", snapshotBase64: "AAA=" },
        { result: "something newer", docGuid: "typed-2" },
        { result: "none", docGuid: "typed-3" },
      ],
      hasBinaryPayload: false,
    };
    for (const artifactId of ["another artifact", ARTIFACT_ID])
      handlers.frame({ ...answer, artifactId }, null);

    expect(answers.map(({ records }) => records)).toEqual([
      [
        { result: "record", docGuid: "typed", snapshotBase64: "AAA=" },
        null,
        { result: "none", docGuid: "typed-3" },
      ],
    ]);
  });
});

describe("ArtifactStreamClient - placed edits", () => {
  const PLACED = {
    placedId: "placing-1",
    onPublishedSeq: 4,
    sessions: [{ docGuid: "typed", snapshotBase64: "AAA=" }],
  };
  it("refuses to send a required statement on a downgraded connection", () => {
    const { client, handlers, sent, downgrade } = connect(8);
    handlers.status("open", null, null, null);
    handlers.frame(
      {
        kind: "doc",
        artifactId: ARTIFACT_ID,
        authorityEpoch: "epoch-1",
        docGuid: "served",
        stateVectorBase64: "AA==",
        hasBinaryPayload: true,
      },
      new Uint8Array([0, 0]),
    );
    client.applyUpdate(
      "served",
      new Uint8Array([0, 0]),
      PLACED,
      Date.now() + 60000,
    );
    expect(sent).toHaveLength(1);
    downgrade();
    expect(
      client.applyUpdate(
        "served",
        new Uint8Array([0, 0]),
        PLACED,
        Date.now() + 60000,
      ),
    ).toBe(false);
    expect(sent).toHaveLength(1);
  });
  const REFUSAL = {
    kind: "placedRefused",
    authorityEpoch: "epoch-1",
    artifactId: ARTIFACT_ID,
    docGuid: "served",
    placedId: "placing-1",
    hasBinaryPayload: false,
  };

  it.each([
    [7, undefined],
    [8, PLACED],
  ])("states them to a host that knows the field (1.%i)", (minor, stated) => {
    const { client, handlers, sent } = connect(minor);
    handlers.status("open", null, null, null);
    client.applyUpdate("served", new Uint8Array([0, 0]), PLACED, null);
    client.applyUpdate("served", new Uint8Array([0, 0]), null, null);

    const frames = sent.map((frame) =>
      artifactSubscribeClientFrameSchemaV18.parse(frame),
    );
    expect(
      frames.map((frame) => frame.kind === "applyUpdate" && frame.placed),
    ).toEqual([stated, undefined]);
  });

  it("hands on a refusal for its own artifact only", () => {
    const { handlers, refusals } = connect(8);
    handlers.status("open", null, null, null);
    for (const artifactId of ["another artifact", ARTIFACT_ID])
      handlers.frame({ ...REFUSAL, artifactId }, null);

    expect(refusals).toEqual([REFUSAL]);
  });
});
