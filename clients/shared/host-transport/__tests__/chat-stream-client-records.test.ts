import {
  turnOrderHash,
  type WireTurnManifest,
  type WireTurnFrame,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "../i-stream-session";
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
  const onSkeletonChunk = vi.fn();
  const reconnect = vi.spyOn(session, "requestReconnect");
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({
      onRecordFrame,
      onSkeletonChunk,
      onWindowedSnapshot,
    }),
  });
  return {
    client,
    session,
    onRecordFrame,
    onSkeletonChunk,
    onWindowedSnapshot,
    reconnect,
  };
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

it.each([81, 82])(
  "leaves 1.%i on its existing callbacks with no turn reads",
  (minor) => {
    const { session, onRecordFrame, client, onWindowedSnapshot } = setup(minor);
    session.deliver(snapshotEnvelope([], []));
    expect(onWindowedSnapshot).toHaveBeenCalledTimes(1);
    client.requestTurn(read);
    expect(session.sent).toEqual([]);
    expect(onRecordFrame).not.toHaveBeenCalled();
  },
);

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

it("forwards the revision of each index part and rejects an unversioned part", () => {
  const { session, onSkeletonChunk, reconnect } = setup(
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  const chunk = { epoch: 1, fromOrdinal: 0, entries: [], isFinal: true };
  const frame = {
    ...base,
    kind: "skeletonChunk",
    chunk: { ...chunk, recordIndexRevision: 9 },
  };
  session.deliver(frame);
  expect(onSkeletonChunk).toHaveBeenCalledExactlyOnceWith(frame);
  session.deliver({ ...frame, chunk });
  expect(reconnect).toHaveBeenCalledOnce();
});

function recordSnapshot(turns: WireTurnManifest[]) {
  const legacy = snapshotEnvelope([], []);
  if (!legacy.snapshot || typeof legacy.snapshot !== "object")
    throw new Error("Missing snapshot");
  const snapshot = {
    ...legacy.snapshot,
    chatRole: { kind: "bot" },
    accessVerdict: { kind: "allowed" },
    publication: { kind: "published" },
    recordIndexRevision: 7,
    turns,
    liveTurnIds: [],
    tail: {
      fromOrdinal: 0,
      messages: [],
      events: [],
      recordTags: { messages: {}, events: {} },
    },
  };
  return { ...legacy, snapshot };
}

it("preserves the roster and rejects an untagged record snapshot", () => {
  const { session, onRecordFrame, onWindowedSnapshot, reconnect } = setup(
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  const legacy = snapshotEnvelope([], []);
  session.deliver(recordSnapshot([]));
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
it.each([81, 82, CHAT_SUBSCRIBE_RECORDS_MINOR])(
  "offers only the proofs understood by minor %i",
  (minor) => {
    const { session, client } = setup(minor);
    client.requestTranscriptRange(range);
    const { heldTurn, ...records } = range;
    expect(session.sent[0]?.request).toEqual(
      minor < CHAT_SUBSCRIBE_RECORDS_MINOR ? { ...records, heldTurn } : records,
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

function transport(kind: "direct" | "pooled") {
  const version = { major: 1, minor: CHAT_SUBSCRIBE_RECORDS_MINOR };
  const { wsStreamClient, session: direct } = stubClientAtVersion(version);
  const socket: IStreamSession = direct;
  let notify: StatusChangeHandler = () => {};
  socket.onStatusChange = (handler) => {
    notify = handler;
  };
  const reconnect = vi.spyOn(direct, "requestReconnect");
  const port = {
    requestSessionReconnect: vi.fn(),
    reopenAfterHandlerFailure: vi.fn(),
    sendStreamFrame: vi.fn(),
    closeStream: vi.fn(),
    streamOutboundDebtBytes: () => 0,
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
        return kind === "direct" ? socket : session;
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
    reconnect,
    deliver(frame: StreamFrameEnvelope) {
      if (kind === "direct") direct.deliver(frame);
      else session.deliverServerFrame(frame, null);
    },
    disconnect() {
      if (kind === "direct") notify("reconnecting", null, null, null);
      else session.notifyStatus("reconnecting", null, null);
    },
    reattach() {
      if (kind === "pooled") {
        session.adoptStreamIdForReopen(2);
        session.updateSchemaVersion(version);
      }
      subscribe();
      if (kind === "direct") notify("open", null, null, null);
      else session.notifyStatus("open", null, null);
    },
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
    } = transport("pooled");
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

it.each(["pooled", "direct"] as const)(
  "allows a ten minute gap behind other traffic on %s",
  (kind) => {
    vi.useFakeTimers();
    const chat = transport(kind);
    try {
      const [first, last] = split();
      chat.deliver(first);
      vi.advanceTimersByTime(600_000);
      chat.deliver(last);
      expect(chat.port.reopenAfterHandlerFailure).not.toHaveBeenCalled();
      expect(chat.reconnect).not.toHaveBeenCalled();
      expect(chat.onRecordFrame).toHaveBeenCalledExactlyOnceWith(notice);
      expect(chat.onRecordTransferBytes).toHaveBeenLastCalledWith(0);
    } finally {
      chat.client.close();
      vi.useRealTimers();
    }
  },
);

it.each(["pooled", "direct"] as const)(
  "releases an interrupted %s transfer before the new subscription",
  (kind) => {
    const chat = transport(kind);
    try {
      const [first, last] = split();
      chat.deliver(first);
      expect(chat.onRecordTransferBytes.mock.calls[0][0]).toBeGreaterThan(0);
      chat.disconnect();
      expect(chat.onRecordTransferBytes).toHaveBeenLastCalledWith(0);
      chat.reattach();
      chat.deliver(first);
      chat.deliver(last);
      expect(chat.onRecordFrame).toHaveBeenCalledExactlyOnceWith(notice);
    } finally {
      chat.client.close();
    }
  },
);

const initial = [{ kind: "message", id: "x", tag: "a" }] as const;
const added = { kind: "event", id: "e", tag: "z" } as const;
function publication(
  order: WireTurnManifest["order"],
  terminal: boolean,
): WireTurnFrame {
  return {
    ...base,
    kind: "turn",
    turns: [
      {
        turnId: notice.turnId,
        state: "present",
        terminal,
        order,
        placement: { epoch: 1, indexRevision: 1, rows: [] },
      },
    ],
    answer: null,
    bodies: {
      messages: [],
      events: [],
      recordTags: { messages: {}, events: {} },
    },
  };
}

const more = {
  keep: 1,
  set: [],
  add: [added],
  check: turnOrderHash([...initial, added]),
};

it("holds the last manifest across record notices, a release and a split UTF-8 turn", () => {
  const chat = transport("pooled");
  chat.deliver(publication([...initial], false));
  chat.deliver(notice);
  const bytes = new TextEncoder().encode(
    JSON.stringify(publication(more, false)),
  );
  const splitAt = bytes.indexOf(0xe2) + 1;
  function part(offset: number, end: number) {
    return {
      ...base,
      kind: "part",
      frameKind: "turn",
      transferId: "part",
      requestId: null,
      ref: null,
      totalBytes: bytes.length,
      offset,
      data: btoa(String.fromCharCode(...bytes.slice(offset, end))),
    };
  }
  chat.deliver(part(0, splitAt));
  expect(
    chat.client.requestTurn({
      ...base,
      kind: "releaseTurn",
      turnId: notice.turnId,
    }),
  ).toBe(true);
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(2);
  chat.deliver(part(splitAt, bytes.length));
  expect(chat.onRecordFrame).toHaveBeenLastCalledWith(
    publication([...initial, added], false),
  );
  const final = [ref, added];
  chat.deliver(
    publication(
      {
        keep: 2,
        set: [{ at: 0, tag: ref.tag }],
        add: [],
        check: turnOrderHash(final),
      },
      true,
    ),
  );
  expect(chat.onRecordFrame).toHaveBeenLastCalledWith(publication(final, true));
  expect(chat.port.reopenAfterHandlerFailure).not.toHaveBeenCalled();
  chat.deliver(
    publication(
      { keep: 2, set: [], add: [], check: turnOrderHash(final) },
      false,
    ),
  );
  expect(chat.port.reopenAfterHandlerFailure).toHaveBeenCalledOnce();
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(4);
  chat.client.close();
});

it("drops the running order on a new subscription but keeps it across a held continuation", () => {
  const chat = transport("pooled");
  chat.deliver(publication([...initial], false));
  chat.session.notifyHeld();
  chat.session.notifyContinued();
  chat.deliver(publication(more, false));
  expect(chat.onRecordFrame).toHaveBeenLastCalledWith(
    publication([...initial, added], false),
  );
  chat.reattach();
  const repeated = publication(
    {
      keep: 2,
      set: [],
      add: [],
      check: more.check,
    },
    false,
  );
  chat.deliver(repeated);
  chat.deliver(repeated);
  expect(chat.port.reopenAfterHandlerFailure).toHaveBeenCalledOnce();
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(2);
  chat.client.close();
});

it("uses only announced orders across later snapshots and clears a removed owner", () => {
  const chat = transport("pooled");
  chat.deliver(recordSnapshot(publication([...initial], false).turns));
  chat.deliver(recordSnapshot([]));
  chat.deliver(recordSnapshot(publication(more, false).turns));
  expect(chat.onRecordFrame).toHaveBeenLastCalledWith(
    expect.objectContaining({
      snapshot: expect.objectContaining({
        turns: publication([...initial, added], false).turns,
      }),
    }),
  );
  const unchanged = publication({ ...more, keep: 2, add: [] }, false);
  chat.deliver(unchanged);
  expect(chat.onRecordFrame).toHaveBeenLastCalledWith(
    publication([...initial, added], false),
  );
  const [owner] = publication([], false).turns;
  chat.deliver(recordSnapshot([{ ...owner, state: "removed" }]));
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(5);
  chat.deliver(unchanged);
  expect(chat.port.reopenAfterHandlerFailure).toHaveBeenCalledOnce();
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(5);
  chat.client.close();
});

it("requires a full first snapshot even if a turn arrived before it", () => {
  const chat = transport("pooled");
  chat.deliver(publication([...initial], false));
  chat.deliver(recordSnapshot(publication(more, false).turns));
  expect(chat.port.reopenAfterHandlerFailure).toHaveBeenCalledOnce();
  expect(chat.onRecordFrame).toHaveBeenCalledTimes(1);
  chat.client.close();
});
