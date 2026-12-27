import { expect, it, vi } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ChatPartControl } from "@traycer/protocol/host/agent/gui/chat-subscribe-parts";
import { ChatStreamClient } from "../chat-stream-client";
import type { IStreamClient } from "../i-stream-client";
import type { ServerFrameHandler } from "../i-stream-session";
import {
  IDS,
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
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: (_method, provider) => {
      params = provider;
      return session;
    },
    getMethodSchemaVersion: () => version,
  };
  const dispatch = vi.fn();
  const dispose = vi.fn();
  const snapshot = vi.fn();
  const controls: ((c: ChatPartControl) => void)[] = [];
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    callbacks: noopCallbacks({
      onWindowedSnapshot: snapshot,
      openingTranscript: {
        wanted: () => true,
        onFrame: vi.fn(),
        onState: vi.fn(),
      },
      parts: {
        reserve: (_attempt, send) => {
          controls.push(send);
          return {
            credit: 1048576,
            maxFrameBytes: 600000,
            receive: dispatch,
            dispose,
          };
        },
      },
    }),
  });
  return {
    params,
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
  c.receive({ kind: "snapshot", hasBinaryPayload: false }, null);
  expect(c.dispose).not.toHaveBeenCalled();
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
