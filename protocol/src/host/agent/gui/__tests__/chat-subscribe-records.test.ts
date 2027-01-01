import {
  resolveTurnFrame,
  resolveTurnSnapshot,
  turnOrderHash,
  type RecordRef,
  type ShortTurnOrder,
  type WireTurnFrame,
} from "../subscribe-records";
import { CHAT_SUBSCRIBE_RECORDS_MINOR } from "../chat-subscribe-connector-minors";
import { z } from "zod";
import { assistantRow, rangeFrame } from "./chat-subscribe-frame-fixtures";
import { liveSnapshot } from "./outside-conversations-fixtures";
import { projectChatServerFrameForVersion } from "../chat-frame-compat";
import { expect, it } from "vitest";
import { hostStreamRpcRegistry } from "../../../registry";
import {
  chatApprovalStateSchema,
  chatSubscribeV181,
  chatSubscribeV182,
  chatSubscribeWindowedServerFrameSchemaV183,
  openChatSubscribeWindowedServerFrameSchemaV183,
} from "../subscribe";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const legacy = [chatSubscribeV181, chatSubscribeV182];
const latest = line.versions[line.latestMinor].contract;
const base = { epicId: "e", chatId: "c", hasBinaryPayload: false } as const;
const ref = { kind: "message", id: "x", tag: "a" };
const group = {
  turnId: "t/a",
  order: [ref],
  terminal: false,
  state: "present",
  placement: { epoch: 1, indexRevision: 4, rows: [] },
};
const move = {
  ...base,
  kind: "turn",
  turns: [
    { ...group, order: [], state: "removed" },
    { ...group, turnId: "t/b" },
  ],
  bodies: {
    messages: [],
    events: [],
    recordTags: { messages: {}, events: {} },
  },
  answer: null,
};

it("negotiates a grouped move and demand only on the records line", () => {
  expect(line.latestMinor).toBeGreaterThanOrEqual(CHAT_SUBSCRIBE_RECORDS_MINOR);
  const read = {
    ...base,
    kind: "readTurn",
    request: { requestId: "r", turnId: "t/a", want: "all", held: [ref] },
  };
  expect(latest.clientFrameSchema.parse(read)).toEqual(read);
  expect(latest.serverFrameSchema.parse(move)).toEqual(move);
  for (const peer of legacy) {
    expect(peer.clientFrameSchema.safeParse(read).success).toBe(false);
    expect(peer.serverFrameSchema.safeParse(move).success).toBe(false);
  }
});

it("checks typed owners and preserves notice versus retag on both decoders", () => {
  const record = {
    ...base,
    kind: "record",
    turnId: "t/a",
    recordKind: "message",
    id: "x",
    from: "a",
    to: "b",
  };
  for (const schema of [
    latest.serverFrameSchema,
    chatSubscribeWindowedServerFrameSchemaV183,
  ]) {
    for (const op of ["notice", "retag"]) {
      const change = { ...record, change: { op } };
      expect(schema.parse(change)).toEqual(change);
    }
    expect(
      schema.safeParse({ ...move, turns: [group, move.turns[1]] }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...move,
        turns: [{ ...group, order: [ref, { ...ref, kind: "event" }] }],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...move,
        bodies: { ...move.bodies, recordTags: { messages: { x: "a" } } },
      }).success,
    ).toBe(false);
    const part = {
      ...base,
      kind: "part",
      frameKind: "record",
      ref,
      requestId: null,
      transferId: "a",
      offset: 0,
      totalBytes: 2,
      data: "e30=",
    };
    expect(schema.parse(part)).toEqual(part);
    expect(schema.safeParse({ ...part, offset: 2 }).success).toBe(false);
  }
});

it("requires tags on ranges but preserves omission indices", () => {
  const range = {
    requestId: "r",
    epoch: 1,
    fromOrdinal: 0,
    rowIds: ["a"],
    messages: [],
    events: [],
    reachedStart: true,
    reachedEnd: true,
    omitted: [{ ...ref, index: 0 }],
  };
  const frame = { ...base, kind: "range", range };
  expect(chatSubscribeV181.serverFrameSchema.safeParse(frame).success).toBe(
    true,
  );
  expect(latest.serverFrameSchema.safeParse(frame).success).toBe(false);
  const tagged = {
    ...frame,
    range: { ...range, recordTags: move.bodies.recordTags },
  };
  expect(latest.serverFrameSchema.parse(tagged)).toMatchObject(tagged);
});

const assistant = assistantRow([]);
const owner = {
  ...group,
  turnId: "t/turn-1",
  order: [{ ...ref, id: "assistant-1" }],
};
const tags = { messages: { "assistant-1": "a" }, events: {} };
const bodies = { messages: [assistant], events: [], recordTags: tags };
const answer = {
  requestId: "r",
  turnId: owner.turnId,
  status: "ok",
  unchanged: [],
  unavailable: [],
};
const reply = { ...move, turns: [owner], bodies, answer };
const old = liveSnapshot(assistant);
const snapshot = z.record(z.string(), z.unknown()).parse(old.snapshot);
const tail = {
  ...z.record(z.string(), z.unknown()).parse(snapshot.tail),
  recordTags: tags,
};
const current = {
  ...old,
  snapshot: {
    ...snapshot,
    recordIndexRevision: 4,
    tail,
    turns: [owner],
    liveTurnIds: [owner.turnId],
  },
};
const heldTurn = {
  generation: "g",
  turnId: "turn-1",
  messageId: "assistant-1",
  blocksVersion: 7,
  digest: "d",
};

it("keeps the original permission and snapshot bytes on each negotiated line", () => {
  const approval = {
    kind: "tool",
    card: chatApprovalStateSchema.parse({
      approvalId: "original",
      toolName: "bash",
      description: "Run tests",
      input: { command: "bun run test" },
      requestedAt: 1,
    }),
  };
  const permission = {
    id: "confirmation",
    kind: "permission",
    blockId: "block",
    responders: "owner",
    settlement: null,
    payload: { approval, allowScopes: ["once"], linkedRequestId: null },
  };
  const relayed = {
    approval,
    allowScopes: ["once", "chat"],
    source: {
      epicId: "task",
      epicTitle: null,
      chatId: "source",
      agentId: "agent",
      agentName: null,
    },
    target: {
      hostId: "host",
      requestId: "original",
      fingerprint: "a".repeat(64),
    },
  };
  const request = {
    ...permission,
    payload: { ...permission.payload, relayed },
  };
  const tagged = {
    ...current,
    snapshot: { ...current.snapshot, pendingRequests: [request] },
  };
  for (const peer of [...legacy, latest]) {
    const version = peer.schemaVersion;
    const expected = peer === chatSubscribeV181 ? permission : request;
    const golden =
      peer === latest
        ? tagged
        : { ...old, snapshot: { ...snapshot, pendingRequests: [expected] } };
    const projected = projectChatServerFrameForVersion(tagged, version);
    expect(peer.serverFrameSchema.parse(tagged)).toEqual(
      peer.serverFrameSchema.parse(golden),
    );
    expect(JSON.stringify(projected)).toBe(JSON.stringify(golden));
    expect(peer.serverFrameSchema.parse(projected)).toMatchObject({
      snapshot: { pendingRequests: [expected] },
    });
    for (const kind of ["requestOpened", "requestChanged"]) {
      const frame = { ...base, kind, request };
      const wire = projectChatServerFrameForVersion(frame, version);
      expect(JSON.stringify(wire)).toBe(
        JSON.stringify({ ...frame, request: expected }),
      );
      expect(peer.serverFrameSchema.parse(wire)).toEqual(wire);
    }
    if (peer !== latest)
      expect(() => projectChatServerFrameForVersion(move, version)).toThrow();
  }
  expect(
    chatSubscribeWindowedServerFrameSchemaV183.parse(tagged),
  ).toMatchObject({ snapshot: { pendingRequests: [request] } });
});

it("retires the held-turn shortcut in both directions only on the records line", () => {
  const request = {
    ...base,
    kind: "loadRange",
    request: {
      epoch: 0,
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 65536,
      requestId: "r",
      heldTurn,
    },
  };
  for (const peer of legacy)
    expect(peer.clientFrameSchema.safeParse(request).success).toBe(true);
  expect(latest.clientFrameSchema.safeParse(request).success).toBe(false);
  const r = rangeFrame(assistant);
  const coverage = {
    ...r,
    range: {
      ...z.record(z.string(), z.unknown()).parse(r.range),
      recordTags: tags,
      heldTurn: { ...heldTurn, kind: "coverage", count: 1, fromOrdinal: 0 },
    },
  };
  for (const peer of legacy)
    expect(peer.serverFrameSchema.safeParse(coverage).success).toBe(true);
  for (const schema of [
    latest.serverFrameSchema,
    chatSubscribeWindowedServerFrameSchemaV183,
  ])
    expect(schema.safeParse(coverage).success).toBe(false);
});

const chunk = { epoch: 1, fromOrdinal: 0, entries: [], isFinal: true };
const part = {
  ...base,
  kind: "skeletonChunk",
  chunk: { ...chunk, recordIndexRevision: 5 },
};
it("keeps index part bytes unchanged for older peers", () => {
  for (const peer of legacy) {
    const projected = projectChatServerFrameForVersion(
      part,
      peer.schemaVersion,
    );
    expect(JSON.stringify(projected)).toBe(JSON.stringify({ ...part, chunk }));
    expect(peer.serverFrameSchema.parse(projected)).toEqual(projected);
  }
});

for (const [name, schema] of [
  ["open", latest.serverFrameSchema],
  ["closed", chatSubscribeWindowedServerFrameSchemaV183],
] as const) {
  it(
    name +
      " identifies a rebuilding index and later parts even without manifests",
    () => {
      const rebuilding = {
        ...current,
        snapshot: {
          ...current.snapshot,
          indexRevision: null,
          turns: [],
          liveTurnIds: [],
          tail: { fromOrdinal: 0, ...move.bodies },
        },
      };
      expect(schema.parse(rebuilding)).toMatchObject({
        snapshot: { indexRevision: null, recordIndexRevision: 4 },
      });
      expect(
        schema.safeParse({
          ...rebuilding,
          snapshot: { ...rebuilding.snapshot, recordIndexRevision: undefined },
        }).success,
      ).toBe(false);
      expect(schema.parse(part)).toEqual(part);
      expect(schema.safeParse({ ...part, chunk }).success).toBe(false);
    },
  );
  it(name + " requires a revision and an ordinal for every visible row", () => {
    const row = {
      rowId: "assistant:turn-1",
      context: {},
      hidden: false,
      ordinal: null,
    };
    function accepts(placement: unknown) {
      return schema.safeParse({ ...reply, turns: [{ ...owner, placement }] })
        .success;
    }
    expect(accepts({ ...group.placement, indexRevision: null })).toBe(false);
    expect(accepts({ ...group.placement, rows: [row] })).toBe(false);
    expect(
      accepts({ ...group.placement, rows: [{ ...row, hidden: true }] }),
    ).toBe(true);
    expect(
      accepts({ ...group.placement, rows: [{ ...row, ordinal: 0 }] }),
    ).toBe(true);
  });
  it(
    name +
      " requires owners, including the opening runs, but permits older tagged offers",
    () => {
      expect(schema.parse(current)).toMatchObject({
        snapshot: { turns: [owner], liveTurnIds: [owner.turnId] },
      });
      const missing = { ...current.snapshot, turns: [], liveTurnIds: [] };
      expect(schema.safeParse({ ...current, snapshot: missing }).success).toBe(
        false,
      );
      expect(
        schema.safeParse({
          ...current,
          snapshot: {
            ...missing,
            tail: { fromOrdinal: 1, ...move.bodies },
            openingRows: [{ ...tail, rowIds: ["r"] }],
          },
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...reply,
          turns: [{ ...owner, dependsOn: [owner.turnId] }],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...reply,
          bodies: {
            ...bodies,
            recordTags: { ...tags, messages: { "assistant-1": "old" } },
          },
        }).success,
      ).toBe(true);
    },
  );
  it(name + " requires a complete, consistent readTurn outcome", () => {
    expect(
      schema.safeParse({ ...reply, turns: [], bodies: move.bodies }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...reply,
        turns: [{ ...owner, state: "removed", order: [] }],
        bodies: move.bodies,
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...reply,
        bodies: move.bodies,
        answer: {
          ...answer,
          status: "unavailable",
          unchanged: owner.order,
          unavailable: owner.order,
        },
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...reply, turns: [group] }).success).toBe(false);
  });
  it(name + " checks decoded part size against remaining bytes", () => {
    const part = {
      ...base,
      kind: "part",
      frameKind: "record",
      requestId: null,
      transferId: "z",
      ref,
      offset: 1,
      totalBytes: 2,
      data: "e30=",
    };
    expect(schema.safeParse(part).success).toBe(false);
    expect(schema.safeParse({ ...part, totalBytes: 3 }).success).toBe(true);
    const maximum = {
      ...part,
      totalBytes: 600000,
      data: "A".repeat(699051) + "=",
    };
    expect(schema.safeParse(maximum).success).toBe(true);
    expect(
      schema.safeParse({ ...maximum, data: "A".repeat(699052) }).success,
    ).toBe(false);
  });
}

function parseTurn(input: unknown): WireTurnFrame {
  const parsed = openChatSubscribeWindowedServerFrameSchemaV183.parse(input);
  if (parsed.kind !== "turn") throw new Error("Expected turn");
  return parsed;
}

it("includes field boundaries, kind, tags and order in the check", () => {
  const a: RecordRef = { kind: "message", id: "hi", tag: "jk" };
  const b: RecordRef = { kind: "event", id: "k", tag: "l" };
  const check = turnOrderHash([a, b]);
  for (const other of [
    [{ ...a, id: "h", tag: "ijk" }, b],
    [{ ...a, kind: "event" as const }, b],
    [a, { ...b, tag: "m" }],
    [b, a],
  ])
    expect(turnOrderHash(other)).not.toBe(check);
});

it("resolves a randomized stream of additions, edits and full replacements exactly", () => {
  let seed = 239;
  function pick(n: number): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  }
  const bases = new Map<string, RecordRef[]>();
  let order: RecordRef[] = [];
  for (let i = 0; i < 500; i++) {
    const previous = order;
    const patch: ShortTurnOrder = {
      keep: previous.length,
      set: [],
      add: [],
      check: "",
    };
    order = previous.slice();
    const full = i === 0 || pick(11) === 0;
    if (full) {
      order.splice(0, pick(order.length + 1));
      order.reverse();
    }
    if (order.length && pick(3) !== 0) {
      const at = pick(order.length);
      const tag = "edit" + i;
      patch.set.push({ at, tag });
      order[at] = { ...order[at], tag };
    }
    if (!order.length || pick(4) !== 0) {
      const next: RecordRef = {
        kind: pick(3) ? "message" : "event",
        id: "✓:" + i,
        tag: "a",
      };
      patch.add.push(next);
      order.push(next);
    }
    patch.check = turnOrderHash(order);
    const input = {
      ...move,
      turns: [{ ...group, order: full ? order : patch }],
    };
    const expected = { ...move, turns: [{ ...group, order }] };
    const resolved = resolveTurnFrame(parseTurn(input), bases);
    expect(resolved).toEqual(parseTurn(expected));
    if (!resolved) throw new Error("Expected resolved order");
    if (i) expect(bases.get(group.turnId)).toEqual(previous);
    bases.set(group.turnId, resolved.turns[0].order);
  }
});

it("allows short turns and later snapshots only on the records line", () => {
  const patch = {
    keep: 1,
    set: [],
    add: [],
    check: turnOrderHash([{ kind: "message", id: "assistant-1", tag: "a" }]),
  };
  const turns = [{ ...owner, order: patch }];
  const wire = { ...reply, turns };
  for (const schema of [
    latest.serverFrameSchema,
    chatSubscribeWindowedServerFrameSchemaV183,
  ]) {
    expect(schema.parse(wire)).toMatchObject({ turns });
    const later = { ...current, snapshot: { ...current.snapshot, turns } };
    expect(schema.parse(later)).toMatchObject({ snapshot: { turns } });
    expect(
      schema.safeParse({ ...wire, turns: [{ ...turns[0], state: "removed" }] })
        .success,
    ).toBe(false);
  }
  const parsed = openChatSubscribeWindowedServerFrameSchemaV183.parse({
    ...current,
    snapshot: { ...current.snapshot, turns },
  });
  if (parsed.kind !== "snapshot") throw new Error("Expected snapshot");
  const base = new Map([
    [owner.turnId, [{ kind: "message" as const, id: "assistant-1", tag: "a" }]],
  ]);
  expect(resolveTurnSnapshot(parsed.snapshot, undefined)).toBeNull();
  expect(resolveTurnSnapshot(parsed.snapshot, base)?.turns).toEqual([owner]);
  expect(
    resolveTurnSnapshot({ ...parsed.snapshot, liveTurnIds: ["absent"] }, base),
  ).toBeNull();
  const wrongOwner = [{ kind: "message" as const, id: "y", tag: "a" }];
  expect(
    resolveTurnSnapshot(
      {
        ...parsed.snapshot,
        turns: parsed.snapshot.turns.map((t) => ({
          ...t,
          order: { ...patch, check: turnOrderHash(wrongOwner) },
        })),
      },
      new Map([[owner.turnId, wrongOwner]]),
    ),
  ).toBeNull();
  for (const peer of legacy)
    expect(peer.serverFrameSchema.safeParse(wire).success).toBe(false);
});

it("rejects ambiguous edits, invalid ownership and overlapping answers after resolution", () => {
  const before: RecordRef[] = [{ kind: "message", id: "x", tag: "a" }];
  const bases = new Map([[group.turnId, before]]);
  const order = { keep: 1, set: [], add: [], check: turnOrderHash(before) };
  const wire = { ...move, turns: [{ ...group, order }] };
  const at = { at: 0, tag: "a" };
  for (const bad of [
    { ...order, set: [at, at] },
    { ...order, set: [{ ...at, at: 1 }] },
    { ...order, keep: 2 },
    { ...order, check: "bad" },
    { ...order, add: before, check: turnOrderHash([...before, ...before]) },
  ]) {
    expect(
      resolveTurnFrame(
        parseTurn({ ...move, turns: [{ ...group, order: bad }] }),
        bases,
      ),
    ).toBeNull();
  }
  expect(resolveTurnFrame(parseTurn(wire), new Map())).toBeNull();
  for (const bad of [
    { ...wire, turns: [...wire.turns, group] },
    { ...wire, turns: [...wire.turns, { ...group, turnId: "other" }] },
    { ...wire, turns: [{ ...group, order, dependsOn: [group.turnId] }] },
    { ...wire, bodies },
    {
      ...wire,
      answer: { ...answer, turnId: group.turnId, unchanged: [ref, ref] },
    },
  ])
    expect(resolveTurnFrame(parseTurn(bad), bases)).toBeNull();
  expect(resolveTurnFrame(parseTurn(wire), bases)?.turns).toEqual([group]);
});
