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
