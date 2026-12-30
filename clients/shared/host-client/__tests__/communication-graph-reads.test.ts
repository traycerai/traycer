import { describe, expect, it, vi } from "vitest";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  type SchemaVersion,
  splitConnectionManifest,
} from "@traycer/protocol/framework/index";
import type { HostFrame } from "@traycer/protocol/framework/ws-protocol";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { makeFactory } from "@traycer-clients/shared/test-fixtures/stub-web-socket";
import { HostRpcError } from "../../host-transport/host-messenger";
import { WsRpcClient } from "../../host-transport/ws-rpc-client";
import {
  NonAdvancingPairPageError,
  readCommunicationGraphPairPage,
  readCommunicationGraphPairWindow,
} from "../communication-graph-reads";
import { HostClient } from "../host-client";
import { HostRequestControlFlowError } from "../host-request-coordinator";
import { mockLocalHostEntry } from "../mock/mock-host-directory";

const RESPONSE_TIMEOUT_MS = 240_000;
const REQUEST_ID = "req-graph-read";
const A = "018f2e34-1234-7abc-8def-000000000001";
const B = "018f2e34-1234-7abc-8def-000000000002";
const C = "018f2e34-1234-7abc-8def-000000000003";

/** What a peer of this client's own versions lists. */
const PEER_MANIFEST = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
);

/**
 * A `HostClient` over the real socket client, and a peer that lists every
 * method at this client's versions and answers one request with a raw frame.
 */
function hostAnswering() {
  const { factory, sockets, nextSocket } = makeFactory();
  const messenger = new WsRpcClient<HostRpcRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostRpcRegistry,
    requestId: () => REQUEST_ID,
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    schedulingPolicy: {
      modeFor: () => "latest",
      joinResponseTimeoutMs: () => RESPONSE_TIMEOUT_MS,
    },
    requestCoordinator: null,
    findHostById: () => mockLocalHostEntry,
  });
  client.setRequestContext(createRendererContextFixture({}));
  const socketCreated = nextSocket();

  /** Opens the connection, up to the open frame being sent. */
  async function opened() {
    await socketCreated;
    const { socket } = sockets[0];
    const openSent = socket.nextSend();
    socket.fireOpen();
    await openSent;
    return socket;
  }

  /** Opens the connection, up to the request frame being sent. */
  async function requested(): Promise<void> {
    const socket = await opened();
    const requestSent = socket.nextSend();
    socket.fireMessage({ kind: "openAck", ...PEER_MANIFEST });
    await requestSent;
  }

  async function answer(
    method: string,
    schemaVersion: SchemaVersion,
    result: unknown,
  ): Promise<void> {
    await requested();
    const frame: HostFrame = {
      kind: "response",
      requestId: REQUEST_ID,
      method,
      schemaVersion,
      result,
      error: null,
    };
    sockets[0].socket.fireMessage(frame);
  }

  return {
    reader: client.createRequester(mockLocalHostEntry),
    messenger,
    opened,
    requested,
    answer,
  };
}

const OPTIONS = {
  responseTimeoutMs: RESPONSE_TIMEOUT_MS,
  signal: undefined,
};

function isUnreadable(error: unknown): boolean {
  return error instanceof HostRpcError && error.code === "RPC_ERROR";
}

const PAIR_PARAMS = {
  epicId: "epic-1",
  sides: { a: ["bot-a"], b: ["bot-b"] },
  before: { capturedAt: 200, eventId: B },
  maxRows: 50,
  maxBytes: 4096,
};

const PAIR_EVENT = {
  eventId: A,
  originHostId: "host-1",
  originSequence: 1,
  ingestVersion: 1,
  kind: "a2a_message",
  capturedAt: 100,
  senderAgentId: "bot-a",
  receiverAgentId: "bot-b",
  responseId: "thread-1",
  inReplyTo: null,
  expectReply: true,
  messageText: "hello",
  noticeReason: null,
  originKind: "gui_message",
  originChatId: "chat-a",
  originRefId: "message-1",
  historicalUpload: false,
  peerEpicId: null,
};

const PAIR_ANSWER = {
  result: "page" as const,
  events: [PAIR_EVENT],
  next: { capturedAt: 100, eventId: A },
  resumeCursor: {
    ingestVersion: 1,
    eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
  },
};

describe.each([
  {
    method: "host.communicationGraph.readPairPage" as const,
    schemaVersion: { major: 2, minor: 0 },
    params: PAIR_PARAMS,
  },
  {
    method: "environment.communicationGraph.readPairPage" as const,
    schemaVersion: { major: 1, minor: 0 },
    params: { ...PAIR_PARAMS, environmentId: "environment-1" },
  },
])("$method read", ({ method, schemaVersion, params }) => {
  async function read(result: unknown) {
    const peer = hostAnswering();
    const settled = readCommunicationGraphPairPage(
      peer.reader,
      method,
      params,
      OPTIONS,
    ).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await peer.answer(method, schemaVersion, result);
    return settled;
  }

  it("parses an answer and drops a key the contract leaves out", async () => {
    const outcome = await read({
      ...PAIR_ANSWER,
      events: [{ ...PAIR_EVENT, extra: true }],
      before: null,
    });

    expect(outcome.value).toStrictEqual(PAIR_ANSWER);
  });

  it("refuses an answer without next", async () => {
    const outcome = await read({
      result: "page",
      events: [PAIR_EVENT],
      resumeCursor: null,
    });

    expect(outcome.error).toSatisfy(isUnreadable);
  });

  it.each([
    { where: "the position asked from", next: { capturedAt: 200, eventId: B } },
    {
      where: "the same time with a later event id",
      next: { capturedAt: 200, eventId: C },
    },
    {
      where: "a later time with an earlier event id",
      next: { capturedAt: 300, eventId: A },
    },
  ])("refuses a page whose next is $where", async ({ next }) => {
    const outcome = await read({ ...PAIR_ANSWER, next });

    expect(outcome.error).toBeInstanceOf(NonAdvancingPairPageError);
  });

  it("accepts a page whose next has the same time and an earlier event id", async () => {
    const result = { ...PAIR_ANSWER, next: { capturedAt: 200, eventId: A } };

    const outcome = await read(result);

    expect(outcome.value).toStrictEqual(result);
  });

  it("gives an unavailable answer as it is", async () => {
    const result = { result: "unavailable", reason: "index-missing" };

    const outcome = await read(result);

    expect(outcome.value).toStrictEqual(result);
  });

  it("asks with the caller's timeout and no idempotency key", async () => {
    const peer = hostAnswering();
    const sent = vi.spyOn(peer.messenger, "requestWithResponseTimeout");

    const pending = readCommunicationGraphPairPage(
      peer.reader,
      method,
      params,
      OPTIONS,
    );
    await peer.answer(method, schemaVersion, PAIR_ANSWER);
    await pending;

    expect(sent).toHaveBeenCalledWith(
      method,
      params,
      RESPONSE_TIMEOUT_MS,
      expect.objectContaining({ idempotencyKey: null }),
    );
  });

  it("ends when the caller's signal aborts", async () => {
    const peer = hostAnswering();
    const caller = new AbortController();

    const pending = readCommunicationGraphPairPage(
      peer.reader,
      method,
      params,
      { responseTimeoutMs: RESPONSE_TIMEOUT_MS, signal: caller.signal },
    );
    await peer.requested();
    caller.abort();

    await expect(pending).rejects.toBeInstanceOf(HostRequestControlFlowError);
  });
});

it("distinguishes a newer page that repeats its bound", async () => {
  const peer = hostAnswering();
  const method = "host.communicationGraph.readPairPage";
  const after = PAIR_PARAMS.before;
  const pending = readCommunicationGraphPairWindow(
    peer.reader,
    method,
    { ...PAIR_PARAMS, before: null, after },
    new AbortController().signal,
  );
  const settled = expect(pending).rejects.toBeInstanceOf(
    NonAdvancingPairPageError,
  );
  await peer.answer(
    method,
    { major: 2, minor: 1 },
    {
      ...PAIR_ANSWER,
      events: [],
      next: null,
      newer: after,
      anchor: null,
    },
  );
  await settled;
});

describe("host.communicationGraph.readPairPage against a relay at 1.0", () => {
  it("is refused before a request frame is sent", async () => {
    const peer = hostAnswering();
    const pending = readCommunicationGraphPairPage(
      peer.reader,
      "host.communicationGraph.readPairPage",
      PAIR_PARAMS,
      OPTIONS,
    );
    const socket = await peer.opened();
    const sent = socket.nextSend().then(() => "a request was sent");
    socket.fireMessage({
      kind: "openAck",
      manifest: PEER_MANIFEST.manifest,
      optionalManifest: {
        ...PEER_MANIFEST.optionalManifest,
        "host.communicationGraph.readPairPage": { major: 1, minor: 0 },
      },
    });

    await expect(Promise.race([pending, sent])).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError && error.code === "DOWNGRADE_UNSUPPORTED",
    );
  });
});
