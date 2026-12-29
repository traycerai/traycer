import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import {
  MAX_MUX_MESSAGE_BYTES,
  QosClass,
} from "@traycer/protocol/host-transport/mux";
import { CHAT_SUBSCRIBE_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { expect, it, vi } from "vitest";
import { ChatStreamClient } from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  stubClientAtVersion,
  snapshotEnvelope,
} from "./chat-stream-client-test-support";

const base = { ...IDS, hasBinaryPayload: false } as const;
const ref = { kind: "message", id: "x", tag: "b" } as const;
const notice = {
  ...base,
  kind: "record",
  turnId: "t/✓",
  id: "x",
  recordKind: "message",
  from: "a",
  to: "b",
  change: { op: "notice" },
} as const;
const read = {
  ...base,
  kind: "readTurn" as const,
  request: { requestId: "r", turnId: "t/✓", want: "all" as const, held: [] },
};

function setup(minor: number) {
  const { wsStreamClient, session } = stubClientAtVersion({ major: 1, minor });
  const onRecordFrame = vi.fn();
  const onWindowedSnapshot = vi.fn();
  const reconnect = vi.spyOn(session, "requestReconnect");
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({ onRecordFrame, onWindowedSnapshot }),
  });
  return { client, session, onRecordFrame, onWindowedSnapshot, reconnect };
}

function split() {
  const bytes = new TextEncoder().encode(JSON.stringify(notice));
  const boundary = bytes.indexOf(0xe2) + 1;
  function part(offset: number, end: number) {
    return {
      ...base,
      kind: "part",
      frameKind: "record",
      transferId: "r",
      requestId: null,
      ref,
      totalBytes: bytes.length,
      offset,
      data: btoa(String.fromCharCode(...bytes.slice(offset, end))),
    };
  }
  return [part(0, boundary), part(boundary, bytes.length)] as const;
}

it("reassembles one ordered record across a split UTF-8 character", () => {
  const { session, onRecordFrame, client } = setup(
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  const [first, last] = split();
  session.deliver(first);
  expect(onRecordFrame).not.toHaveBeenCalled();
  session.deliver(last);
  expect(onRecordFrame).toHaveBeenCalledExactlyOnceWith(notice);
  client.requestTurn(read);
  expect(session.sent).toEqual([read]);
});

it("leaves 1.81 on its existing callbacks with no turn reads", () => {
  const { session, onRecordFrame, client, onWindowedSnapshot } = setup(81);
  session.deliver(snapshotEnvelope([], []));
  expect(onWindowedSnapshot).toHaveBeenCalledTimes(1);
  client.requestTurn(read);
  expect(session.sent).toEqual([]);
  expect(onRecordFrame).not.toHaveBeenCalled();
});

it("rejects an interrupted transfer and never dispatches the suffix", () => {
  const { session, onRecordFrame, reconnect } = setup(
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  const [first, last] = split();
  session.deliver(first);
  session.deliver({ ...last, transferId: "other" });
  session.deliver(notice);
  expect(reconnect).toHaveBeenCalledOnce();
  expect(onRecordFrame).not.toHaveBeenCalled();
});

it("preserves the roster and rejects an untagged record snapshot", () => {
  const { session, onRecordFrame, onWindowedSnapshot, reconnect } = setup(
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  const legacy = snapshotEnvelope([], []);
  if (!legacy.snapshot || typeof legacy.snapshot !== "object")
    throw new Error("Missing snapshot");
  const snapshot = {
    ...legacy.snapshot,
    chatRole: { kind: "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
    turns: [],
    liveTurnIds: [],
    tail: {
      fromOrdinal: 0,
      messages: [],
      events: [],
      recordTags: { messages: {}, events: {} },
    },
  };
  session.deliver({ ...legacy, snapshot });
  expect(onRecordFrame).toHaveBeenCalledWith(
    expect.objectContaining({
      snapshot: expect.objectContaining({ turns: [], liveTurnIds: [] }),
    }),
  );
  session.deliver(legacy);
  expect(reconnect).toHaveBeenCalledOnce();
  expect(onWindowedSnapshot).not.toHaveBeenCalled();
});

it("finishes a large frame before the following delta", () => {
  const { session, onRecordFrame } = setup(CHAT_SUBSCRIBE_RECORDS_MINOR);
  const [header] = split();
  const large = {
    ...notice,
    turnId: "t/a",
    change: {
      op: "delta",
      event: {
        type: "text.delta",
        blockId: "b",
        timestamp: 1,
        delta: "a".repeat(1024 * 1024),
      },
    },
  };
  const text = JSON.stringify(large);
  const limit = 512 * 1024;
  for (let offset = 0; offset < text.length; offset += limit) {
    session.deliver({
      ...header,
      offset,
      totalBytes: text.length,
      data: btoa(text.slice(offset, offset + limit)),
    });
  }
  const next = {
    ...large,
    from: "b",
    to: "c",
    change: { op: "delta", event: { ...large.change.event, delta: "!" } },
  };
  session.deliver(next);
  expect(onRecordFrame.mock.calls).toEqual([[large], [next]]);
});

it.each([{ offset: 0 }, { ref: { ...ref, tag: "wrong" } }, { totalBytes: 1 }])(
  "rejects inconsistent metadata %j",
  (bad) => {
    const { session, onRecordFrame, reconnect } = setup(
      CHAT_SUBSCRIBE_RECORDS_MINOR,
    );
    const [first, last] = split();
    session.deliver(first);
    session.deliver({ ...last, ...bad });
    expect(reconnect).toHaveBeenCalledOnce();
    expect(onRecordFrame).not.toHaveBeenCalled();
  },
);

it("discards the old stream's partial body on renegotiation to 1.81", () => {
  const version = { major: 1, minor: CHAT_SUBSCRIBE_RECORDS_MINOR };
  const { wsStreamClient, session } = stubClientAtVersion(version);
  const onRecordTransferBytes = vi.fn();
  const onWindowedSnapshot = vi.fn();
  let subscribe = () => {};
  const client = new ChatStreamClient({
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    wsStreamClient: {
      ...wsStreamClient,
      subscribeWithParamsProvider: (_method, provider) => {
        subscribe = () => {
          provider(version);
        };
        subscribe();
        return session;
      },
    },
    callbacks: noopCallbacks({ onRecordTransferBytes, onWindowedSnapshot }),
  });
  session.deliver(split()[0]);
  expect(onRecordTransferBytes.mock.calls[0][0]).toBeGreaterThan(0);
  version.minor = 81;
  subscribe();
  expect(onRecordTransferBytes).toHaveBeenLastCalledWith(0);
  session.deliver(snapshotEnvelope([], []));
  expect(onWindowedSnapshot).toHaveBeenCalledOnce();
  client.close();
});

const range = {
  epoch: 0,
  fromOrdinal: 0,
  toOrdinal: 0,
  maxBytes: 65536,
  requestId: "r",
  heldTurn: {
    generation: "g",
    turnId: "turn-1",
    messageId: "assistant-1",
    blocksVersion: 7,
    digest: "d",
  },
  held: [ref],
};
it.each([81, CHAT_SUBSCRIBE_RECORDS_MINOR])(
  "offers only the proofs understood by minor %i",
  (minor) => {
    const { session, client } = setup(minor);
    client.requestTranscriptRange(range);
    const { heldTurn, ...records } = range;
    expect(session.sent[0]?.request).toEqual(
      minor === 81 ? { ...records, heldTurn } : records,
    );
  },
);

it("bounds the logical body including the mux header and blocks reads until reattachment", () => {
  const { session, client, reconnect } = setup(CHAT_SUBSCRIBE_RECORDS_MINOR);
  session.deliver({ ...split()[0], totalBytes: MAX_MUX_MESSAGE_BYTES });
  expect(reconnect).toHaveBeenCalledOnce();
  client.requestTranscriptRange(range);
  client.requestResnapshot();
  client.requestTurn(read);
  expect(session.sent).toEqual([]);
});

it("bounds per-part overhead for tiny fragments", () => {
  const { session, reconnect } = setup(CHAT_SUBSCRIBE_RECORDS_MINOR);
  const header = { ...split()[0], totalBytes: 3000, data: "YQ==" };
  for (let offset = 0; offset < 2048; offset++)
    session.deliver({ ...header, offset });
  expect(reconnect).not.toHaveBeenCalled();
  session.deliver({ ...header, offset: 2048 });
  expect(reconnect).toHaveBeenCalledOnce();
});

function pooled() {
  const version = { major: 1, minor: CHAT_SUBSCRIBE_RECORDS_MINOR };
  const { wsStreamClient } = stubClientAtVersion(version);
  const port = {
    requestSessionReconnect: vi.fn(),
    reopenAfterHandlerFailure: vi.fn(),
    sendStreamFrame: vi.fn(),
    closeStream: vi.fn(),
    streamOutboundDebtBytes: () => 0,
    receivingFrame: vi.fn(() => false),
  };
  let subscribe = () => {};
  const session = new LogicalStream({
    streamId: 1,
    method: "chat.subscribe",
    paramsProvider: () => ({}),
    schemaVersion: version,
    requiredSchemaVersion: null,
    qos: QosClass.INTERACTIVE,
    port,
  });
  session.updateSchemaVersion(version);
  const onRecordFrame = vi.fn(),
    onRecordTransferBytes = vi.fn();
  const client = new ChatStreamClient({
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => {},
    wsStreamClient: {
      ...wsStreamClient,
      subscribeWithParamsProvider: (_, provider) => {
        subscribe = () => {
          provider(version);
        };
        subscribe();
        return session;
      },
    },
    callbacks: noopCallbacks({ onRecordFrame, onRecordTransferBytes }),
  });
  return {
    session,
    port,
    client,
    onRecordFrame,
    onRecordTransferBytes,
    subscribe,
  };
}

it.each([true, false])(
  "requires a fresh logical subscription on a broken transfer (held %s)",
  (held) => {
    const {
      session,
      client,
      port,
      onRecordFrame,
      onRecordTransferBytes,
      subscribe,
    } = pooled();
    const [first, last] = split();
    session.deliverServerFrame(first, null);
    if (held) session.notifyHeld();
    session.deliverServerFrame({ ...last, transferId: "bad" }, null);
    expect(port.reopenAfterHandlerFailure).toHaveBeenCalledWith(1);
    expect(port.requestSessionReconnect).not.toHaveBeenCalled();
    expect(onRecordTransferBytes).toHaveBeenLastCalledWith(0);
    if (!held) session.notifyHeld();
    session.notifyContinued();
    session.deliverServerFrame(notice, null);
    expect(onRecordFrame).not.toHaveBeenCalled();
    expect(client.requestTurn(read)).toBe(false);
    session.adoptStreamIdForReopen(2);
    subscribe();
    session.deliverServerFrame(notice, null);
    expect(onRecordFrame).toHaveBeenCalledOnce();
    expect(client.requestTurn(read)).toBe(true);
    client.close();
  },
);

it("waits through a hold and receiving mux chunks, then releases an abandoned prefix", () => {
  vi.useFakeTimers();
  try {
    const { session, port, onRecordTransferBytes, client } = pooled();
    session.deliverServerFrame(split()[0], null);
    session.notifyHeld();
    vi.advanceTimersByTime(3600000);
    session.notifyContinued();
    port.receivingFrame.mockReturnValue(true);
    vi.advanceTimersByTime(120000);
    expect(port.reopenAfterHandlerFailure).not.toHaveBeenCalled();
    port.receivingFrame.mockReturnValue(false);
    vi.advanceTimersByTime(60000);
    expect(port.reopenAfterHandlerFailure).toHaveBeenCalledOnce();
    expect(onRecordTransferBytes).toHaveBeenLastCalledWith(0);
    client.close();
  } finally {
    vi.useRealTimers();
  }
});
