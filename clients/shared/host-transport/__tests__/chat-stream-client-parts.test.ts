import { expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { prepareStreamSubscribeRequest as remoteOpen } from "@traycer/protocol/host-transport/remote/stream-codec";
import { prepareStreamSubscribeRequest as localOpen } from "../ws-stream-client";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ChatPartControl } from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import { ChatStreamClient } from "../chat-stream-client";
import type { IStreamClient } from "../i-stream-client";
import type {
  ServerFrameHandler,
  StatusChangeHandler,
} from "../i-stream-session";
import {
  IDS,
  OPENING,
  rangeEnvelope,
  noopCallbacks,
  snapshotEnvelope,
  StubStreamSession,
} from "./chat-stream-client-test-support";

const version = { major: 1, minor: 76 };
const bytes = new Uint8Array([0xf0, 0x9f]);
const packet = {
  type: "fragment",
  transfer: 4,
  offset: 0,
  object: 0,
  objectOffset: 0,
  definition: null,
  length: 2,
  end: false,
  objectEnd: false,
  begin: { purpose: { type: "snapshot", through: 0 }, objects: 1, bytes: 512 },
};
const data = {
  kind: "turnData",
  hasBinaryPayload: true,
  attempt: 1,
  generation: 7,
  packet,
};
const probe = {
  ...data,
  hasBinaryPayload: false,
  packet: { type: "probe", bootstrap: 4, through: 0 },
};

function open() {
  return configured(true, false);
}
function configured(wantPreview: boolean, focused: boolean) {
  const session = new StubStreamSession(version);
  let params = (v: SchemaVersion | null): unknown => {
    throw new Error(String(v));
  };
  let receive: ServerFrameHandler = () => {
    throw new Error("No handler");
  };
  session.onServerFrame = (fn) => {
    receive = fn;
  };
  let status: StatusChangeHandler = () => {
    throw new Error("Missing status handler");
  };
  session.onStatusChange = (handler) => {
    status = handler;
  };
  const reconnect = vi.spyOn(session, "requestReconnect");
  const withdraw = vi.fn();
  const restart = vi.fn();
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProviderAtVersion: (_method, _pin, provider) => {
      params = provider;
      return session;
    },
    subscribeWithParamsProvider: () => session,
    getMethodSchemaVersion: () => version,
  };
  const dispatch = vi.fn();
  const checked = vi.fn(),
    skeleton = vi.fn(),
    range = vi.fn(),
    preview = vi.fn(),
    state = vi.fn();
  const dispose = vi.fn();
  const snapshot = vi.fn();
  const controls: ((c: ChatPartControl) => void)[] = [];
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: { ownerUserId: "user-1", publicId: null },
    expectationChecked: false,
    onExpectationChecked: checked,
    callbacks: noopCallbacks({
      readFocusedIndex: () => (focused ? { ruleVersion: 15 } : null),
      onWindowedSnapshot: snapshot,
      onSkeletonChunk: skeleton,
      onRange: range,
      openingTranscript: {
        wanted: () => wantPreview,
        onFrame: preview,
        onState: state,
      },
      parts: {
        restart,
        reserve: (_attempt, send) => {
          controls.push(send);
          return {
            credit: 1048576,
            maxFrameBytes: 600000,
            withdraw,
            receive: dispatch,
            dispose,
          };
        },
      },
    }),
  });
  return {
    params,
    status,
    restart,
    reconnect,
    withdraw,
    checked,
    skeleton,
    range,
    preview,
    state,
    receive,
    dispatch,
    dispose,
    snapshot,
    controls,
    client,
    sent: session.sent,
  };
}

it("negotiates anew on each attach, fences delayed controls and drops a previous generation", () => {
  const c = open();
  for (const v of [
    null,
    { major: 1, minor: 75 },
    { major: 2, minor: 76 },
    { major: 1, minor: 77 },
  ]) {
    expect(c.params(v)).not.toHaveProperty("parts");
    c.receive(data, bytes);
  }
  expect(c.dispatch).not.toHaveBeenCalled();
  expect(c.params(version)).toMatchObject({ parts: { attempt: 1 } });
  c.receive(data, bytes);
  c.receive({ ...data, generation: 6 }, bytes);
  expect(c.dispatch).toHaveBeenCalledExactlyOnceWith(data, bytes);
  const first = c.sent[0];
  expect(first).toMatchObject({ control: { type: "began", bootstrap: 4 } });
  expect(hostDispatchIsCurrent(first)).toBe(true);
  expect(c.params(version)).toMatchObject({ parts: { attempt: 2 } });
  expect(hostDispatchIsCurrent(first)).toBe(false);
  c.controls[0]({ type: "applied", generation: 7, bootstrap: 4, through: 0 });
  c.receive(data, bytes);
  expect(c.sent).toHaveLength(1);
  c.receive({ ...data, attempt: 2 }, bytes);
  expect(c.dispatch).toHaveBeenCalledTimes(2);
  c.params(null);
  expect(c.dispose).toHaveBeenCalledTimes(2);
  c.client.close();
});

it("requests a missing begin, repeats receipt and keeps Applied separate even at sequence zero", () => {
  const c = open();
  c.params(version);
  c.receive(probe, null);
  expect(c.checked).not.toHaveBeenCalled();
  expect(c.sent).toMatchObject([{ control: { type: "repeatBegin" } }]);
  expect(c.dispatch).not.toHaveBeenCalled();
  c.receive(data, bytes);
  c.receive(data, bytes);
  expect(c.dispatch).toHaveBeenCalledTimes(1);
  expect(c.sent.slice(1)).toMatchObject([
    { control: { type: "began" } },
    { control: { type: "began" } },
  ]);
  c.receive(probe, null);
  expect(c.dispatch).toHaveBeenLastCalledWith(probe, null);
  const applied = {
    type: "applied",
    generation: 7,
    bootstrap: 4,
    through: 0,
  } as const;
  c.controls[0]({ ...applied, bootstrap: 5 });
  c.controls[0](applied);
  expect(c.sent).toHaveLength(4);
  expect(c.sent[3]).toMatchObject({ control: applied });
  c.client.close();
  c.controls[0](applied);
  expect(c.sent).toHaveLength(4);
  expect(c.dispose).toHaveBeenCalledOnce();
});

it("checks binary lengths, flags and encoded cost before admission or dispatch", () => {
  const c = open();
  c.params(version);
  c.receive(data, null);
  c.receive(data, bytes.subarray(1));
  c.receive(probe, bytes);
  c.receive({ ...data, packet: { ...packet, offset: -1 } }, bytes);
  for (const length of [600000, 599900, 5 * 1024 * 1024, 20 * 1024 * 1024]) {
    c.receive(
      {
        ...data,
        packet: {
          ...packet,
          length,
          begin: { ...packet.begin, bytes: length + 1 },
        },
      },
      new Uint8Array(length),
    );
  }
  expect(c.sent).toEqual([]);
  expect(c.dispatch).not.toHaveBeenCalled();
  const length = 512 * 1024;
  c.receive(
    {
      ...data,
      packet: {
        ...packet,
        length,
        begin: { ...packet.begin, bytes: length + 1 },
      },
    },
    new Uint8Array(length),
  );
  expect(c.dispatch).toHaveBeenCalledOnce();
  c.receive(snapshotEnvelope([], []), null);
  expect(c.snapshot).not.toHaveBeenCalled();
  c.client.close();
});

it("releases the offer only on a valid ordinary snapshot and stays on legacy frames", () => {
  const c = open();
  c.params(version);
  c.controls[0]({ type: "repeatBegin" });
  expect(c.sent).toEqual([]);
  c.receive({ kind: "snapshot", hasBinaryPayload: false }, null);
  expect(c.dispose).not.toHaveBeenCalled();
  const opening = { ...OPENING, transcriptEpoch: 0 };
  c.receive(opening, null);
  expect(c.preview).toHaveBeenCalledOnce();
  const chunk = {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    ...IDS,
    chunk: { epoch: 0, fromOrdinal: 0, entries: [], isFinal: true },
  };
  const answer = rangeEnvelope([], []);
  c.receive(chunk, null);
  c.receive(answer, null);
  expect([c.skeleton.mock.calls.length, c.range.mock.calls.length]).toEqual([
    1, 1,
  ]);
  c.receive(
    {
      ...IDS,
      kind: "openingTranscriptState",
      hasBinaryPayload: false,
      state: "questioned",
    },
    null,
  );
  expect(c.state).toHaveBeenCalledOnce();
  c.receive(chunk, null);
  c.receive(answer, null);
  expect([c.skeleton.mock.calls.length, c.range.mock.calls.length]).toEqual([
    1, 1,
  ]);
  expect(c.checked).not.toHaveBeenCalled();
  const snapshot = snapshotEnvelope([], []);
  if (!snapshot.snapshot || typeof snapshot.snapshot !== "object")
    throw new Error("Expected a windowed snapshot");
  c.receive(
    {
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
    },
    null,
  );
  expect(c.checked).toHaveBeenCalledOnce();
  expect(c.snapshot).toHaveBeenCalledOnce();
  expect(c.dispose).toHaveBeenCalledOnce();
  c.receive(data, bytes);
  expect(c.dispatch).not.toHaveBeenCalled();
  c.client.close();
});

it("keeps an opening provisional, fences it on withdrawal and admits only a snapshot begin", () => {
  const c = open();
  c.params(version);
  const opening = {
    ...data,
    generation: 2,
    packet: {
      ...packet,
      transfer: 1,
      begin: { ...packet.begin, purpose: { type: "opening", at: 0 } },
    },
  };
  c.receive(opening, bytes);
  expect(c.dispatch).toHaveBeenCalledExactlyOnceWith(opening, bytes);
  c.controls[0]({ type: "applied", generation: 2, bootstrap: 1, through: 0 });
  expect(c.sent).toEqual([]);
  c.receive(
    {
      ...IDS,
      kind: "openingTranscriptState",
      hasBinaryPayload: false,
      state: "questioned",
    },
    null,
  );
  c.receive(opening, bytes);
  expect(c.dispatch).toHaveBeenCalledOnce();
  c.receive(data, bytes);
  expect(c.dispatch).toHaveBeenLastCalledWith(data, bytes);
  c.client.close();
});
it("leaves the pin unchecked when the remainder cannot finish both objects", () => {
  const c = open();
  c.params(version);
  c.receive(
    {
      ...data,
      packet: { ...packet, begin: { ...packet.begin, objects: 2, bytes: 3 } },
    },
    bytes,
  );
  expect(c.sent).toEqual([]);
  expect(c.checked).not.toHaveBeenCalled();
  expect(c.dispatch).not.toHaveBeenCalled();
  c.receive({ ...data, generation: 8 }, bytes);
  expect(c.checked).toHaveBeenCalledOnce();
  expect(c.sent).toMatchObject([{ control: { generation: 8, type: "began" } }]);
  c.client.close();
});

it("repeats a receipt only for identical begin metadata and bytes", () => {
  const c = open();
  c.params(version);
  c.receive(data, bytes);
  for (const change of [{ bytes: 513 }, { objects: 2 }]) {
    c.receive(
      { ...data, packet: { ...packet, begin: { ...packet.begin, ...change } } },
      bytes,
    );
  }
  c.receive(data, new Uint8Array([1, 2]));
  expect(c.sent).toHaveLength(1);
  c.receive(data, bytes.slice());
  expect(c.sent).toHaveLength(2);
  expect(c.dispatch).toHaveBeenCalledOnce();
  expect(c.checked).toHaveBeenCalledOnce();
  c.client.close();
});
const provisional = {
  ...data,
  packet: {
    ...packet,
    transfer: 2,
    begin: { ...packet.begin, purpose: { type: "opening", at: 0 } },
  },
};
const suffix = {
  ...data,
  packet: { ...packet, transfer: 2, begin: null, offset: 2, objectOffset: 2 },
};
function withdrawal(state: string) {
  return {
    ...IDS,
    kind: "openingTranscriptState",
    hasBinaryPayload: false,
    state,
  };
}
it.each(["ended", "deleted", "refused"])(
  "fences the entire provisional attach on %s",
  (state) => {
    const c = open();
    c.params(version);
    c.receive(provisional, bytes);
    c.receive(withdrawal(state), null);
    c.receive(data, bytes);
    c.receive(suffix, bytes);
    c.receive(snapshotEnvelope([], []), null);
    expect(c.state).toHaveBeenCalledOnce();
    expect(c.withdraw).toHaveBeenCalledExactlyOnceWith(state);
    expect(c.dispose).toHaveBeenCalledOnce();
    expect(c.checked).not.toHaveBeenCalled();
    expect(c.sent).toEqual([]);
    expect(c.dispatch).toHaveBeenCalledOnce();
    expect(c.snapshot).not.toHaveBeenCalled();
    c.client.close();
  },
);
it.each(["questioned", "frozen"])(
  "retires the preview on %s without losing a subsequent live bootstrap",
  (state) => {
    const c = open();
    c.params(version);
    c.receive(provisional, bytes);
    c.receive(withdrawal(state), null);
    c.receive(suffix, bytes);
    c.receive({ ...data, packet: { ...packet, transfer: 2 } }, bytes);
    expect(c.checked).not.toHaveBeenCalled();
    expect(c.sent).toEqual([]);
    c.receive(data, bytes);
    c.receive(withdrawal("refused"), null);
    c.receive(suffix, bytes);
    c.receive(provisional, bytes);
    expect(c.withdraw.mock.calls).toEqual([[state], ["refused"]]);
    expect(c.dispose).toHaveBeenCalledOnce();
    expect(c.dispatch).toHaveBeenCalledTimes(2);
    expect(c.dispatch).toHaveBeenLastCalledWith(data, bytes);
    expect(c.checked).toHaveBeenCalledOnce();
    c.client.close();
  },
);
it("preserves held continuity but disposes and fences controls before an unheld redial", () => {
  const c = open();
  c.params(version);
  c.receive(data, bytes);
  c.status("reconnecting", null, null, "held");
  c.status("open", null, null, "continued");
  expect(c.dispose).not.toHaveBeenCalled();
  expect(hostDispatchIsCurrent(c.sent[0])).toBe(true);
  c.status("reconnecting", null, null, null);
  expect(hostDispatchIsCurrent(c.sent[0])).toBe(false);
  c.controls[0]({ type: "applied", generation: 7, bootstrap: 4, through: 0 });
  c.receive(data, bytes);
  expect(c.sent).toHaveLength(1);
  expect(c.dispose).toHaveBeenCalledOnce();
  c.client.close();
});
it.each(["silent", "partial"])(
  "replaces just the %s logical chat on expiry, even across a held resume",
  (mode) => {
    vi.useFakeTimers();
    try {
      const sessions: StubStreamSession[] = [];
      const statuses: StatusChangeHandler[] = [];
      const dispatch = vi.fn(),
        dispose = vi.fn();
      const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
        subscribe: () => {
          throw new Error("Expected a provider");
        },
        subscribeWithParamsProvider: (_method, provider) => {
          const session = new StubStreamSession(version);
          vi.spyOn(session, "close");
          vi.spyOn(session, "requestReconnect");
          session.onStatusChange = (fn) => {
            statuses.push(fn);
          };
          sessions.push(session);
          // The transport reads params as part of subscribing, never on resume.
          provider(version);
          return session;
        },
        getMethodSchemaVersion: () => version,
      };
      const frames: ServerFrameHandler[] = [];
      const start = (): ChatStreamClient =>
        new ChatStreamClient({
          wsStreamClient,
          ...IDS,
          callbacks: noopCallbacks({
            onOpenStream: (stream) => {
              stream.onServerFrame = (handler) => {
                frames.push(handler);
              };
            },
            parts: {
              restart: () => {
                client = start();
              },
              reserve: () => ({
                credit: 1048576,
                maxFrameBytes: 600000,
                withdraw: vi.fn(),
                receive: dispatch,
                dispose,
              }),
            },
          }),
        });
      let client = start();
      if (mode === "partial") frames[0](data, bytes);
      statuses[0]("reconnecting", null, null, "held");
      vi.advanceTimersByTime(mode === "partial" ? 90001 : 100001);
      statuses[0]("open", null, null, "continued");
      frames[0](data, bytes);
      frames[0](probe, null);
      expect(dispose).toHaveBeenCalledOnce();
      expect(sessions[0].requestReconnect).not.toHaveBeenCalled();
      expect(sessions[0].close).toHaveBeenCalledOnce();
      expect(sessions).toHaveLength(2);
      expect(dispatch).toHaveBeenCalledTimes(mode === "partial" ? 1 : 0);
      frames[1](data, bytes);
      expect(sessions[1].sent).toMatchObject([{ control: { type: "began" } }]);
      client.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
it("charges the aggregate window before dispatch and bounds simultaneous transfers", () => {
  const c = open();
  c.params(version);
  c.receive(data, bytes);
  function more(transfer: number, length: number) {
    c.receive(
      {
        ...data,
        packet: {
          ...packet,
          transfer,
          length,
          begin: {
            purpose: { type: "range", requestId: "range-1", at: 0 },
            objects: 1,
            bytes: length + 2,
          },
        },
      },
      new Uint8Array(length),
    );
  }
  more(5, 524288);
  more(6, 524288);
  expect(c.dispatch).toHaveBeenCalledTimes(2);
  for (let t = 7; t < 20; t++) more(t, 2);
  expect(c.dispatch).toHaveBeenCalledTimes(8);
  c.client.close();
});
it("preserves the encoded open of every earlier minor, including the 1.75 provider order", () => {
  for (const focused of [false, true])
    for (const preview of [false, true]) {
      const c = configured(preview, focused);
      for (let minor = 0; minor <= 75; minor++) {
        const v = { major: 1, minor };
        const params = c.params(v);
        for (const prepare of [localOpen, remoteOpen]) {
          const encode = (minor: number) =>
            JSON.stringify(
              prepare(
                hostStreamRpcRegistry,
                "chat.subscribe",
                { major: 1, minor },
                v,
                params,
              ),
            );
          expect(encode(76)).toBe(encode(75));
        }
      }
      c.client.close();
    }
});

it.each([
  { objects: 2, size: 2, accepted: false },
  { objects: 2, size: 4, accepted: true },
  { objects: 2, size: 5, accepted: false },
  { objects: 2, size: 10_000_000, accepted: false },
  { objects: 3, size: 4, accepted: false },
  { objects: 3, size: 3, accepted: true },
])(
  "checks the extent of a split definition of $size bytes in a $objects object transfer",
  ({ objects, size, accepted }) => {
    const c = open();
    c.params(version);
    c.receive(
      {
        ...data,
        packet: {
          ...packet,
          objectEnd: true,
          begin: { ...packet.begin, objects, bytes: 6 },
        },
      },
      bytes,
    );
    expect(c.dispatch).toHaveBeenCalledOnce();
    const def = {
      ...packet,
      begin: null,
      offset: 2,
      object: 1,
      length: 1,
      definition: {
        handle: { slot: 1, incarnation: 1 },
        kind: "part",
        witness: "proof",
        revision: 1,
        bytes: size,
      },
    };
    c.receive({ ...data, packet: def }, bytes.slice(0, 1));
    expect(c.dispatch).toHaveBeenCalledTimes(accepted ? 2 : 1);
    if (accepted) {
      c.receive(
        {
          ...data,
          packet: {
            ...def,
            definition: null,
            offset: 3,
            objectOffset: 1,
            length: size - 1,
            objectEnd: true,
            end: objects === 2,
          },
        },
        new Uint8Array(size - 1),
      );
      expect(c.dispatch).toHaveBeenCalledTimes(3);
    }
    c.client.close();
  },
);

const live = {
  ...data,
  packet: {
    ...packet,
    objectEnd: true,
    end: true,
    begin: { ...packet.begin, bytes: 2 },
  },
};
const applied = {
  type: "applied",
  generation: 7,
  bootstrap: 4,
  through: 0,
} as const;
const finished = { type: "finished", generation: 7, transfer: 4 } as const;
it.each(["ordinary", "parts"])(
  "delivers %s preview withdrawal during bootstrap and fences a pending promotion",
  (origin) => {
    const c = open();
    c.params(version);
    if (origin === "ordinary") c.receive(OPENING, null);
    else c.receive(provisional, bytes);
    c.receive(data, bytes);
    c.receive(withdrawal("deleted"), null);
    c.receive({ ...suffix, packet: { ...suffix.packet, transfer: 4 } }, bytes);
    expect(c.state).toHaveBeenCalledOnce();
    expect(c.withdraw).toHaveBeenCalledExactlyOnceWith("deleted");
    expect(c.dispose).toHaveBeenCalledOnce();
    expect(c.dispatch).toHaveBeenLastCalledWith(data, bytes);
    c.client.close();
  },
);
it("withdraws the provisional task list without disposing a committed live chat", () => {
  const c = open();
  c.params(version);
  c.receive(OPENING, null);
  c.receive(live, bytes);
  c.controls[0](finished);
  c.controls[0](applied);
  c.receive(withdrawal("refused"), null);
  expect(c.state).toHaveBeenCalledOnce();
  expect(c.withdraw).toHaveBeenCalledExactlyOnceWith("refused");
  expect(c.dispose).not.toHaveBeenCalled();
  c.receive(probe, null);
  expect(c.dispatch).toHaveBeenLastCalledWith(probe, null);
  c.client.close();
});
it.each([{ chatId: "other" }, { epicId: "other" }])(
  "ignores declines and withdrawals for another target %o",
  (target) => {
    const c = open();
    c.params(version);
    const f = snapshotEnvelope([], []);
    if (!f.snapshot || typeof f.snapshot !== "object")
      throw new Error("Missing snapshot");
    c.receive(
      {
        ...f,
        ...target,
        snapshot: {
          ...f.snapshot,
          chatRole: { kind: "unavailable", reason: "missing-chat-facts" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
        },
      },
      null,
    );
    c.receive({ ...withdrawal("refused"), ...target }, null);
    expect(c.checked).not.toHaveBeenCalled();
    expect(c.snapshot).not.toHaveBeenCalled();
    expect(c.state).not.toHaveBeenCalled();
    expect(c.dispose).not.toHaveBeenCalled();
    c.receive(data, bytes);
    expect(c.dispatch).toHaveBeenCalledOnce();
    c.client.close();
  },
);
it.each(["finished", "cancelAck"] as const)(
  "repeats %s for a late transfer without renewing a lease",
  (type) => {
    vi.useFakeTimers();
    try {
      const c = open();
      c.params(version);
      c.receive(live, bytes);
      c.controls[0](finished);
      c.controls[0](applied);
      const range = {
        ...data,
        packet: {
          ...live.packet,
          transfer: 5,
          begin: {
            ...live.packet.begin,
            purpose: { type: "range", requestId: "range-1", at: 0 },
          },
        },
      };
      c.receive(range, bytes);
      const terminal = { type, generation: 7, transfer: 5 };
      if (type === "cancelAck") {
        c.controls[0]({ ...terminal, type: "cancel" });
        c.receive(
          { ...probe, packet: { type: "cancelled", transfer: 5 } },
          null,
        );
      }
      c.controls[0](terminal);
      const before = c.dispatch.mock.calls.length,
        sent = c.sent.length;
      c.receive(range, bytes);
      expect(c.dispatch).toHaveBeenCalledTimes(before);
      expect(c.sent.slice(sent)).toMatchObject([{ control: terminal }]);
      vi.advanceTimersByTime(100001);
      expect(c.dispose).not.toHaveBeenCalled();
      expect(c.restart).not.toHaveBeenCalled();
      c.client.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
it("holds a hole for a paused range while later transfers finish and replay", () => {
  const c = open();
  c.params(version);
  c.receive(live, bytes);
  c.controls[0](finished);
  c.controls[0](applied);
  const range = (transfer: number) => ({
    ...data,
    packet: {
      ...live.packet,
      transfer,
      begin: {
        ...live.packet.begin,
        purpose: { type: "range", requestId: "range-1", at: 0 },
      },
    },
  });
  c.receive(range(5), bytes);
  for (let transfer = 6; transfer < 500; transfer++) {
    c.receive(range(transfer), bytes);
    c.controls[0]({ ...finished, transfer });
  }
  expect(c.dispatch).toHaveBeenCalledTimes(496);
  c.receive(range(499), bytes);
  expect(c.dispatch).toHaveBeenCalledTimes(496);
  c.controls[0]({ ...finished, transfer: 5 });
  c.receive(range(5), bytes);
  expect(c.sent.at(-1)).toMatchObject({
    control: { ...finished, transfer: 5 },
  });
  expect(c.dispatch).toHaveBeenCalledTimes(496);
  c.client.close();
});
it("repeats the lost bootstrap disposition on an identical begin and suffix without applying again", () => {
  vi.useFakeTimers();
  try {
    const c = open();
    c.params(version);
    const first = {
      ...data,
      packet: { ...packet, begin: { ...packet.begin, bytes: 4 } },
    };
    const last = {
      ...data,
      packet: {
        ...packet,
        offset: 2,
        objectOffset: 2,
        begin: null,
        end: true,
        objectEnd: true,
      },
    };
    c.receive(first, bytes);
    c.receive(last, bytes);
    c.controls[0](finished);
    c.controls[0](applied);
    const sent = c.sent.length;
    c.receive(last, bytes);
    c.receive(first, bytes.slice());
    c.receive(data, bytes);
    c.receive(first, Uint8Array.of(1, 2));
    expect(c.sent.slice(sent)).toMatchObject([
      { control: finished },
      { control: { type: "began", bootstrap: 4, generation: 7 } },
      { control: finished },
    ]);
    expect(c.dispatch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    c.client.close();
  } finally {
    vi.useRealTimers();
  }
});

it("never infers delivery when a cancelled transfer outlives its exact receipt", () => {
  const c = open();
  c.params(version);
  c.receive(live, bytes);
  c.controls[0](finished);
  c.controls[0](applied);
  for (let transfer = 5; transfer <= 69; transfer++)
    c.controls[0]({ type: "cancel", generation: 7, transfer });
  const count = c.sent.length;
  c.receive(
    {
      ...data,
      packet: {
        ...live.packet,
        transfer: 5,
        begin: {
          ...live.packet.begin,
          purpose: { type: "range", requestId: "old", at: 0 },
        },
      },
    },
    bytes,
  );
  expect(c.sent).toHaveLength(count);
  expect(c.dispatch).toHaveBeenCalledOnce();
  expect(c.restart).toHaveBeenCalledOnce();
  c.client.close();
});
