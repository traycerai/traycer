import { describe, expect, it, vi } from "vitest";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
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
  readCommunicationGraphDetails,
  readCommunicationGraphPage,
  readCommunicationGraphPairPage,
} from "../communication-graph-reads";
import { HostClient } from "../host-client";
import { HostRequestControlFlowError } from "../host-request-coordinator";
import { mockLocalHostEntry } from "../mock/mock-host-directory";

const RESPONSE_TIMEOUT_MS = 240_000;
const REQUEST_ID = "req-graph-read";
const A = "018f2e34-1234-7abc-8def-000000000001";
const B = "018f2e34-1234-7abc-8def-000000000002";
const OTHER = "018f2e34-1234-7abc-8def-000000000003";

const PAGE_PARAMS = {
  epicId: "epic-1",
  direction: "before" as const,
  cursor: null,
  includeCursor: false,
  maxRows: 100,
  maxBytes: 4096,
};
const DETAILS_PARAMS = {
  epicId: "epic-1",
  eventIds: [A, B],
  maxBytes: 4096,
};

const ROW = {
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
  noticeReason: null,
  historicalUpload: false,
  peerEpicId: null,
  peerEnd: null,
};

function pageOf(row: object) {
  return {
    taskId: "epic-1",
    events: [row],
    next: null,
    resumeCursor: {
      ingestVersion: 1,
      eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
    },
    chats: [],
  };
}

function entry(eventId: string) {
  return {
    eventId,
    messageText: "hello",
    originKind: "gui_message",
    originChatId: "chat-a",
    originRefId: "message-1",
  };
}

/** What the peer sends back, apart from the request it answers. */
type PeerAnswer =
  | { readonly result: unknown; readonly error: null }
  | {
      readonly result: null;
      readonly error: { readonly code: "FORBIDDEN"; readonly message: string };
    };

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

  /** Opens the connection, up to the request frame being sent. */
  async function requested(): Promise<void> {
    await socketCreated;
    const { socket } = sockets[0];
    const openSent = socket.nextSend();
    socket.fireOpen();
    await openSent;
    const requestSent = socket.nextSend();
    socket.fireMessage({
      kind: "openAck",
      ...splitConnectionManifest(
        hostRpcRegistry,
        RELEASED_FLOOR_METHOD_NAMES,
        SERVES_EVERY_INSTALLED_MAJOR,
      ),
    });
    await requestSent;
  }

  async function answer(method: string, peer: PeerAnswer): Promise<void> {
    await requested();
    const frame: HostFrame = {
      kind: "response",
      requestId: REQUEST_ID,
      method,
      schemaVersion: { major: 1, minor: 0 },
      ...peer,
    };
    sockets[0].socket.fireMessage(frame);
  }

  return {
    reader: client.createRequester(mockLocalHostEntry),
    messenger,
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

describe.each([
  {
    method: "host.communicationGraph.readPage" as const,
    params: PAGE_PARAMS,
  },
  {
    method: "environment.communicationGraph.readPage" as const,
    params: { ...PAGE_PARAMS, environmentId: "environment-1" },
  },
])("$method read", ({ method, params }) => {
  async function read(result: unknown) {
    const peer = hostAnswering();
    const pending = readCommunicationGraphPage(
      peer.reader,
      method,
      params,
      OPTIONS,
    );
    const settled = pending.then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await peer.answer(method, { result, error: null });
    return settled;
  }

  it("drops an older peer's text and origin", async () => {
    const outcome = await read(
      pageOf({
        ...ROW,
        messageText: "hello",
        originKind: null,
        originChatId: "chat-a",
        originRefId: "message-1",
      }),
    );

    expect(outcome.value).toStrictEqual(pageOf(ROW));
  });

  it("refuses a page it cannot read", async () => {
    const outcome = await read({ taskId: "epic-1" });

    expect(outcome.error).toSatisfy(isUnreadable);
  });
});

describe.each([
  {
    method: "host.communicationGraph.readDetails" as const,
    params: DETAILS_PARAMS,
  },
  {
    method: "environment.communicationGraph.readDetails" as const,
    params: { ...DETAILS_PARAMS, environmentId: "environment-1" },
  },
])("$method read", ({ method, params }) => {
  async function read(answer: PeerAnswer) {
    const peer = hostAnswering();
    const settled = readCommunicationGraphDetails(
      peer.reader,
      method,
      params,
      OPTIONS,
    ).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    await peer.answer(method, answer);
    return settled;
  }

  it("gives an answer that keeps to the request", async () => {
    const result = { entries: [entry(A), entry(B)], settledCount: 2 };

    const outcome = await read({ result, error: null });

    expect(outcome.value).toStrictEqual(result);
  });

  it.each([
    { name: "an entry past the settled count", entries: [B], settledCount: 1 },
    { name: "an id not asked", entries: [OTHER], settledCount: 2 },
    { name: "the same entry twice", entries: [A, A], settledCount: 2 },
    { name: "entries in reversed order", entries: [B, A], settledCount: 2 },
    { name: "more settled than asked", entries: [A, B], settledCount: 3 },
    { name: "nothing settled", entries: [], settledCount: 0 },
  ])("refuses $name", async ({ entries, settledCount }) => {
    const outcome = await read({
      result: { entries: entries.map(entry), settledCount },
      error: null,
    });

    expect(outcome.error).toSatisfy(isUnreadable);
  });

  it("passes on the peer's own refusal", async () => {
    const error = { code: "FORBIDDEN" as const, message: "not yours" };

    const outcome = await read({ result: null, error });

    expect(outcome.error).toBeInstanceOf(HostRpcError);
    expect(outcome.error).toMatchObject(error);
  });

  it("asks with the caller's timeout and no idempotency key", async () => {
    const peer = hostAnswering();
    const sent = vi.spyOn(peer.messenger, "requestWithResponseTimeout");

    const pending = readCommunicationGraphDetails(
      peer.reader,
      method,
      params,
      OPTIONS,
    );
    await peer.answer(method, {
      result: { entries: [], settledCount: 2 },
      error: null,
    });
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

    const pending = readCommunicationGraphDetails(peer.reader, method, params, {
      responseTimeoutMs: RESPONSE_TIMEOUT_MS,
      signal: caller.signal,
    });
    await peer.requested();
    caller.abort();

    await expect(pending).rejects.toBeInstanceOf(HostRequestControlFlowError);
  });
});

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
    params: PAIR_PARAMS,
  },
  {
    method: "environment.communicationGraph.readPairPage" as const,
    params: { ...PAIR_PARAMS, environmentId: "environment-1" },
  },
])("$method read", ({ method, params }) => {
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
    await peer.answer(method, { result, error: null });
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

  it("refuses an older peer's answer with before and no next", async () => {
    const outcome = await read({
      result: "page",
      events: [PAIR_EVENT],
      before: { ingestVersion: 1, eventId: A },
      resumeCursor: null,
    });

    expect(outcome.error).toSatisfy(isUnreadable);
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
    await peer.answer(method, { result: PAIR_ANSWER, error: null });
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
