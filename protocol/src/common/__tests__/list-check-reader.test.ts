import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CHECK_BODY_BYTES,
  canonicalJsonStringify,
  listAnswerDigest,
  listRowTag,
} from "../list-check";
import {
  ListCheckReader,
  type ListCheckAttempt,
  type ListCheckResponse,
  type ListCheckScope,
} from "../list-check-reader";

const HOSTS: ListCheckScope = {
  operation: "hosts",
  service: "https://authn.example",
  authority: ["user-1", 1],
  query: {},
};
const OTHER_HOSTS: ListCheckScope = { ...HOSTS, authority: ["user-2", 1] };
const SANDBOXES: ListCheckScope = {
  operation: "sandboxes",
  service: "https://api.example",
  authority: ["user-1", 1],
  query: {},
};

const HELD = { hosts: [{ hostId: "a", n: 1 }] };
const NEXT = { hosts: [{ hostId: "a", n: 2 }] };
const LATER = { hosts: [{ hostId: "a", n: 3 }] };
const CHATS: ListCheckScope = {
  operation: "chats",
  service: "https://api.example",
  authority: ["user-1", 1],
  query: {
    taskId: "task-1",
    includeTombstones: true,
    changes: { since: null },
  },
};
const UNSUPPORTED: ListCheckResponse = { kind: "unsupported" };

type Step = (
  attempt: ListCheckAttempt,
) => ListCheckResponse | Promise<ListCheckResponse>;

function response(
  status: number,
  body: unknown,
  hint: string | null,
): ListCheckResponse {
  return { kind: "response", status, body, hint };
}

function ordinary(data: object): ListCheckResponse {
  return response(200, data, "hosts/1");
}

function envelope(base: object, result: object, body: object): object {
  return {
    rev: 1,
    base: listAnswerDigest("hosts", {}, base),
    digest: listAnswerDigest("hosts", {}, result),
    ...body,
  };
}

function unchanged(data: object): ListCheckResponse {
  return response(200, envelope(data, data, { kind: "unchanged" }), null);
}

function patch(base: object, result: object, order: unknown[]) {
  return response(200, envelope(base, result, { kind: "patch", order }), null);
}

type Send = (
  attempt: ListCheckAttempt,
  dispatch: () => boolean,
) => Promise<ListCheckResponse | { kind: "wait"; resume: () => Promise<void> }>;

/** A transport that answers one step per send and records what it dispatched. */
function transport(...steps: Step[]) {
  const attempts: ListCheckAttempt[] = [];
  return {
    attempts,
    send: async (attempt: ListCheckAttempt, dispatch: () => boolean) => {
      const step = steps.shift();
      if (step === undefined) throw new Error("unexpected send");
      if (!dispatch()) throw new Error("stale dispatch");
      attempts.push(attempt);
      return step(attempt);
    },
  };
}

/** A step whose reply the test releases after observing the send. */
function held() {
  const sent = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<ListCheckResponse>();
  return {
    sent: sent.promise,
    reply: reply.resolve,
    step: () => {
      sent.resolve();
      return reply.promise;
    },
  };
}

function options(scope: ListCheckScope, send: Send) {
  const reasons: string[] = [];
  return {
    reasons,
    scope,
    send,
    current: () => true,
    decode: (raw: unknown): unknown => raw,
    fallback: (reason: string) => {
      reasons.push(reason);
    },
  };
}

async function accept(
  reader: ListCheckReader,
  scope: ListCheckScope,
  ...steps: Step[]
) {
  const wire = transport(...steps);
  const request = options(scope, wire.send);
  const result = await reader.read(request);
  if (result === null) throw new Error("read was discarded");
  result.commit();
  return {
    value: result.value,
    attempts: wire.attempts,
    reasons: request.reasons,
  };
}

function newReader(): ListCheckReader {
  return new ListCheckReader({ bytes: 1_000_000, count: 8 });
}

async function seeded(): Promise<ListCheckReader> {
  const reader = newReader();
  await accept(reader, HOSTS, () => ordinary(HELD));
  return reader;
}

/** What the next read of a scope puts on the wire. */
async function nextAttempt(
  reader: ListCheckReader,
  scope: ListCheckScope,
): Promise<ListCheckAttempt> {
  const wire = transport(() => {
    throw new Error("offline");
  });
  await expect(reader.read(options(scope, wire.send))).rejects.toThrow(
    "offline",
  );
  return wire.attempts[0];
}

function conditional(base: typeof HELD): ListCheckAttempt {
  return {
    kind: "conditional",
    method: "POST",
    path: "/api/v3/hosts/list-check",
    redirect: "manual",
    body: canonicalJsonStringify({
      check: {
        rev: 1,
        base: listAnswerDigest("hosts", {}, base),
        map: base.hosts.map((row) => listRowTag("hosts", {}, row)).join(""),
      },
    }),
  };
}

/** A read whose conditional is unsupported and whose recovery waits to send. */
function parkedRecovery(reader: ListCheckReader) {
  const waiting = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  const dispatched: ListCheckAttempt[] = [];
  let sends = 0;
  const read = reader.read(
    options(HOSTS, async (attempt, dispatch) => {
      sends += 1;
      if (sends === 2) {
        return {
          kind: "wait",
          resume: () => {
            waiting.resolve();
            return resumed.promise;
          },
        };
      }
      dispatch();
      dispatched.push(attempt);
      return sends === 1 ? UNSUPPORTED : ordinary(LATER);
    }),
  );
  return {
    read,
    dispatched,
    waiting: waiting.promise,
    resume: resumed.resolve,
  };
}

const FIRST: ListCheckAttempt = { kind: "ordinary", recovery: false };
const RECOVERY: ListCheckAttempt = { kind: "ordinary", recovery: true };

describe("ListCheckReader negotiation", () => {
  it("checks only after an accepted, hinted ordinary read", async () => {
    const reader = newReader();
    const wire = transport(() => ordinary(HELD));
    const dropped = await reader.read(options(HOSTS, wire.send));
    dropped?.discard();
    expect(wire.attempts).toEqual([FIRST]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);

    await accept(reader, HOSTS, () => ordinary(HELD));
    const checked = await accept(reader, HOSTS, () => unchanged(HELD));
    expect(checked.attempts).toEqual([conditional(HELD)]);
    expect(checked.value).toEqual(HELD);
  });

  it.each([null, "hosts/2", "sandboxes/1", "HOSTS/1", "hosts/1, hosts/1"])(
    "clears support on an ordinary hint of %s",
    async (hint) => {
      const reader = await seeded();
      await accept(
        reader,
        HOSTS,
        () => UNSUPPORTED,
        () => response(200, NEXT, hint),
      );
      expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
    },
  );

  it("never shares a base across authority, service or query", async () => {
    const reader = await seeded();
    for (const scope of [
      OTHER_HOSTS,
      { ...HOSTS, authority: ["user-1", 2] },
      { ...HOSTS, service: "https://other.example" },
      { ...HOSTS, query: { include: "owner" } },
    ]) {
      expect(await nextAttempt(reader, scope)).toEqual(FIRST);
    }
  });

  it("reads whole when even the digest-only body is too large", async () => {
    const scope = {
      ...HOSTS,
      query: { include: "x".repeat(CHECK_BODY_BYTES) },
    };
    const reader = newReader();
    await accept(reader, scope, () => ordinary(HELD));
    const next = await accept(reader, scope, () => ordinary(NEXT));
    expect(next.attempts).toEqual([FIRST]);
    expect(next.reasons).toEqual(["oversize"]);
  });
});

describe("ListCheckReader reconstruction and recovery", () => {
  it("installs a patch as the next base", async () => {
    const reader = await seeded();
    const result = { hosts: [{ hostId: "b", n: 0 }, HELD.hosts[0]] };
    const patched = await accept(reader, HOSTS, () =>
      patch(HELD, result, [result.hosts[0], 0]),
    );
    expect(patched.value).toEqual(result);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(result));
  });

  it("keeps the raw base apart from what the decoder and caller mutate", async () => {
    const reader = await seeded();
    const wire = transport(
      () => unchanged(HELD),
      () => unchanged(HELD),
    );
    const request = {
      ...options(HOSTS, wire.send),
      decode: (raw: unknown) => {
        const view = z.object({ hosts: z.array(z.unknown()) }).parse(raw);
        if (typeof raw === "object" && raw !== null) {
          Reflect.set(raw, "hosts", []);
        }
        return view;
      },
    };
    const first = await reader.read(request);
    first?.commit();
    first?.value.hosts.splice(0);
    const second = await reader.read(request);
    expect(second?.value).toEqual(HELD);
    expect(wire.attempts).toEqual([conditional(HELD), conditional(HELD)]);
  });

  const row = HELD.hosts[0];
  it.each<[string, ListCheckResponse]>([
    ["invalid JSON", response(200, undefined, null)],
    ["a wrong shape", response(200, HELD, null)],
    [
      "another success status",
      response(201, envelope(HELD, HELD, { kind: "unchanged" }), null),
    ],
    ["a wrong base", unchanged(NEXT)],
    [
      "an unknown revision",
      response(200, envelope(HELD, HELD, { rev: 2, kind: "unchanged" }), null),
    ],
    [
      "unchanged with another digest",
      response(200, envelope(HELD, NEXT, { kind: "unchanged" }), null),
    ],
    [
      "a whole digest mismatch",
      response(200, envelope(HELD, LATER, { kind: "whole", data: NEXT }), null),
    ],
    ["a patch digest mismatch", patch(HELD, NEXT, [0])],
    ["a slot out of range", patch(HELD, HELD, [1])],
    ["a reused slot", patch(HELD, { hosts: [row, row] }, [0, 0])],
    ["a repeated id", patch(HELD, { hosts: [row, row] }, [0, row])],
  ])("recovers once from %s", async (_name, corrupt) => {
    const reader = await seeded();
    const recovered = await accept(
      reader,
      HOSTS,
      () => corrupt,
      () => ordinary(NEXT),
    );
    expect(recovered.value).toEqual(NEXT);
    expect(recovered.attempts).toEqual([conditional(HELD), RECOVERY]);
    expect(recovered.reasons).toEqual(["invalid"]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(NEXT));
  });

  it("recovers when the ordinary decoder rejects a verified answer", async () => {
    const reader = await seeded();
    const rejected = { hosts: [{ hostId: "a", n: "two" }] };
    const wire = transport(
      () => patch(HELD, rejected, [rejected.hosts[0]]),
      () => ordinary(NEXT),
    );
    const schema = z.object({
      hosts: z.array(z.object({ hostId: z.string(), n: z.number() })),
    });
    const result = await reader.read({
      ...options(HOSTS, wire.send),
      decode: (raw: unknown) => schema.parse(raw),
    });
    expect(result?.value).toEqual(NEXT);
    expect(wire.attempts).toEqual([conditional(HELD), RECOVERY]);
  });

  it("recovers from a missing route", async () => {
    const reader = await seeded();
    const recovered = await accept(
      reader,
      HOSTS,
      () => UNSUPPORTED,
      () => ordinary(NEXT),
    );
    expect(recovered.attempts).toEqual([conditional(HELD), RECOVERY]);
    expect(recovered.reasons).toEqual(["unsupported"]);
  });

  it("surfaces a failed recovery once and leaves support cleared", async () => {
    const reader = await seeded();
    const wire = transport(
      () => UNSUPPORTED,
      () => {
        throw new Error("recovery failed");
      },
    );
    await expect(reader.read(options(HOSTS, wire.send))).rejects.toThrow(
      "recovery failed",
    );
    expect(wire.attempts).toEqual([conditional(HELD), RECOVERY]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
  });

  it("does not retry an interrupted check and keeps its support", async () => {
    const reader = await seeded();
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(HELD));
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(HELD));
  });

  it("resumes only the unsent recovery leg after an older read re-advertises", async () => {
    const reader = await seeded();
    const older = held();
    const olderWire = transport(older.step, () => ordinary(NEXT));
    const olderRead = reader.read(options(HOSTS, olderWire.send));
    await older.sent;
    const newer = parkedRecovery(reader);
    await newer.waiting;

    older.reply(UNSUPPORTED);
    expect((await olderRead)?.commit()).toBe(true);
    newer.resume();
    const result = await newer.read;
    expect(newer.dispatched).toEqual([conditional(HELD), RECOVERY]);
    expect(result?.value).toEqual(LATER);
    expect(result?.commit()).toBe(true);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(LATER));
  });

  it("does not send a parked recovery behind a newer publication", async () => {
    const reader = await seeded();
    const older = parkedRecovery(reader);
    await older.waiting;
    await accept(reader, HOSTS, () => ordinary(NEXT));

    older.resume();
    expect(await older.read).toBeNull();
    expect(older.dispatched).toEqual([conditional(HELD)]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(NEXT));
  });
});

describe("ListCheckReader races", () => {
  it("assembles each overlapping check against the base it captured", async () => {
    const reader = await seeded();
    const a = held();
    const b = held();
    const readA = reader.read(options(HOSTS, transport(a.step).send));
    const readB = reader.read(options(HOSTS, transport(b.step).send));
    await Promise.all([a.sent, b.sent]);

    a.reply(patch(HELD, NEXT, [NEXT.hosts[0]]));
    expect((await readA)?.commit()).toBe(true);
    b.reply(unchanged(HELD));
    expect((await readB)?.value).toEqual(HELD);
  });

  it("fences an older answer and refusal behind a newer publication", async () => {
    const reader = await seeded();
    const answered = held();
    const refused = held();
    const answeredWire = transport(answered.step);
    const refusedWire = transport(refused.step);
    const olderAnswer = reader.read(options(HOSTS, answeredWire.send));
    const olderRefusal = reader.read(options(HOSTS, refusedWire.send));
    await Promise.all([answered.sent, refused.sent]);
    await accept(reader, HOSTS, () => patch(HELD, NEXT, [NEXT.hosts[0]]));

    answered.reply(unchanged(HELD));
    refused.reply(UNSUPPORTED);
    expect((await olderAnswer)?.commit() ?? false).toBe(false);
    expect(await olderRefusal).toBeNull();
    expect(refusedWire.attempts).toHaveLength(1);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(NEXT));
  });

  it.each(["clear", "invalidate"] as const)(
    "discards a pending check after %s",
    async (action) => {
      const reader = await seeded();
      const pending = held();
      const wire = transport(pending.step);
      const read = reader.read(options(HOSTS, wire.send));
      await pending.sent;
      if (action === "clear") reader.clear();
      else reader.invalidate(HOSTS);

      pending.reply(UNSUPPORTED);
      expect(await read).toBeNull();
      expect(wire.attempts).toHaveLength(1);
      expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
    },
  );

  it.each<[string, ListCheckResponse, typeof HELD]>([
    ["unchanged", unchanged(HELD), HELD],
    ["patch", patch(HELD, NEXT, [NEXT.hosts[0]]), NEXT],
  ])(
    "delivers a dispatched %s after invalidate without retaining it",
    async (_kind, reply, value) => {
      const reader = await seeded();
      const pending = held();
      const wire = transport(pending.step);
      const read = reader.read(options(HOSTS, wire.send));
      await pending.sent;
      reader.invalidate(HOSTS);

      pending.reply(reply);
      const result = await read;
      expect(result?.value).toEqual(value);
      expect(result?.commit()).toBe(false);
      expect(wire.attempts).toHaveLength(1);
      expect(reader.snapshot(HOSTS)).toBeNull();
      expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
    },
  );

  it("drops a sandbox read superseded by a later start", async () => {
    const reader = newReader();
    let latest = 1;
    const pending = held();
    const wire = transport(pending.step);
    const read = reader.read({
      ...options(SANDBOXES, wire.send),
      current: () => latest === 1,
    });
    await pending.sent;
    latest = 2;
    pending.reply(response(200, { sandboxes: [] }, "sandboxes/1"));
    expect(await read).toBeNull();
    expect(await nextAttempt(reader, SANDBOXES)).toEqual(FIRST);
  });

  it.each(["clear", "invalidate", "supersession"] as const)(
    "refuses to commit a candidate after %s",
    async (action) => {
      const reader = newReader();
      let current = true;
      const result = await reader.read({
        ...options(HOSTS, transport(() => ordinary(HELD)).send),
        current: () => current,
      });
      if (action === "clear") reader.clear();
      else if (action === "invalidate") reader.invalidate(HOSTS);
      else current = false;
      expect(result?.commit()).toBe(false);
      expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
    },
  );
});

describe("ListCheckReader reversed entry", () => {
  it.each<[string, ListCheckResponse, typeof HELD]>([
    ["unchanged", unchanged(HELD), HELD],
    ["patch", patch(HELD, LATER, [LATER.hosts[0]]), LATER],
    ["malformed patch", patch(HELD, LATER, [1]), LATER],
  ])(
    "installs a later-ordered %s that entered before an older read published",
    async (kind, reply, value) => {
      const reader = await seeded();
      const pending = held();
      // Only the malformed reply reaches the recovery step.
      const wire = transport(pending.step, () => ordinary(LATER));
      const later = reader.read({ ...options(HOSTS, wire.send), order: 3 });
      await pending.sent;
      const earlier = await reader.read({
        ...options(
          HOSTS,
          transport(() => patch(HELD, NEXT, [NEXT.hosts[0]])).send,
        ),
        order: 2,
      });
      expect(earlier?.commit()).toBe(true);

      pending.reply(reply);
      const result = await later;
      expect(wire.attempts.map((attempt) => attempt.kind)).toEqual(
        kind === "malformed patch"
          ? ["conditional", "ordinary"]
          : ["conditional"],
      );
      expect(result?.value).toEqual(value);
      expect(result?.commit()).toBe(true);
      expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(value));
    },
  );
});

describe("ListCheckReader retained bases", () => {
  it("replaces a held snapshot without losing support", async () => {
    const reader = await seeded();
    reader.replace(HOSTS, NEXT);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(NEXT));
    reader.replace(OTHER_HOSTS, NEXT);
    expect(await nextAttempt(reader, OTHER_HOSTS)).toEqual(FIRST);
  });

  it.each([
    ["with", { tombstones: [] }],
    ["without", {}],
  ])(
    "hands out detached chat snapshots %s tombstones, hinted or not",
    async (_name, extra) => {
      const reader = newReader();
      expect(reader.snapshot(CHATS)).toBeNull();
      const raw = { chats: [{ chatId: "c" }], changeCursor: "k1", ...extra };
      await accept(reader, CHATS, () => response(200, raw, null));
      const copy = reader.snapshot(CHATS);
      expect(copy).toStrictEqual(raw);
      if (typeof copy === "object" && copy !== null) {
        Reflect.set(copy, "chats", []);
      }
      expect(reader.snapshot(CHATS)).toStrictEqual(raw);

      const merged = { ...raw, chats: [{ chatId: "d" }], changeCursor: "k2" };
      reader.replace(CHATS, merged);
      expect(reader.snapshot(CHATS)).toStrictEqual(merged);
      expect(await nextAttempt(reader, CHATS)).toEqual(FIRST);
    },
  );

  it("evicts the least recently used base at the count limit", async () => {
    const reader = new ListCheckReader({ bytes: 1_000_000, count: 1 });
    await accept(reader, HOSTS, () => ordinary(HELD));
    await accept(reader, OTHER_HOSTS, () => ordinary(NEXT));
    expect(await nextAttempt(reader, OTHER_HOSTS)).toEqual(conditional(NEXT));
    const evicted = await accept(reader, HOSTS, () => ordinary(HELD));
    expect(evicted.attempts).toEqual([FIRST]);
    expect(evicted.reasons).toEqual(["evicted"]);
  });

  it("delivers but does not retain an answer over the byte limit", async () => {
    const reader = new ListCheckReader({ bytes: 10, count: 8 });
    const result = await accept(reader, HOSTS, () => ordinary(HELD));
    expect(result.value).toEqual(HELD);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
  });

  it("keeps a base pinned by a pending check until it settles", async () => {
    const reader = new ListCheckReader({ bytes: 1_000_000, count: 1 });
    await accept(reader, HOSTS, () => ordinary(HELD));
    const pending = held();
    const read = reader.read(options(HOSTS, transport(pending.step).send));
    await pending.sent;
    await accept(reader, OTHER_HOSTS, () => ordinary(NEXT));
    expect(await nextAttempt(reader, OTHER_HOSTS)).toEqual(FIRST);

    pending.reply(unchanged(HELD));
    const result = await read;
    expect(result?.value).toEqual(HELD);
    result?.discard();
    await accept(reader, OTHER_HOSTS, () => ordinary(NEXT));
    expect(await nextAttempt(reader, OTHER_HOSTS)).toEqual(conditional(NEXT));
  });
});

async function publish(
  reader: ListCheckReader,
  scope: ListCheckScope,
  order: number,
  ...steps: Step[]
) {
  const wire = transport(...steps);
  const result = await reader.read({ ...options(scope, wire.send), order });
  return {
    value: result?.value,
    committed: result?.commit(),
    attempts: wire.attempts,
  };
}

describe("ListCheckReader explicit order", () => {
  it("keeps one scope's replaced snapshot from fencing on another's order", async () => {
    const reader = newReader();
    await publish(reader, HOSTS, 1, () => ordinary(HELD));
    await publish(reader, OTHER_HOSTS, 100, () => ordinary(HELD));
    reader.replace(HOSTS, NEXT);

    const third = await publish(reader, HOSTS, 3, () =>
      patch(NEXT, LATER, [LATER.hosts[0]]),
    );
    expect(third.attempts).toEqual([conditional(NEXT)]);
    expect(third.committed).toBe(true);
    // A delta merged before the order-3 publication arrives late.
    reader.replaceAt(HOSTS, HELD, 2);
    expect(await nextAttempt(reader, HOSTS)).toEqual(conditional(LATER));
    reader.replaceAt(HOSTS, NEXT, 5);
    expect(reader.snapshot(HOSTS)).toEqual(NEXT);
    expect((await publish(reader, HOSTS, 4)).attempts).toEqual([]);
  });

  it.each<[string, typeof HELD, ListCheckResponse]>([
    ["unchanged", HELD, unchanged(HELD)],
    ["patch", NEXT, patch(HELD, NEXT, [NEXT.hosts[0]])],
    [
      "whole",
      NEXT,
      response(200, envelope(HELD, NEXT, { kind: "whole", data: NEXT }), null),
    ],
  ])(
    "answers %s correctly from a base an older read installed late",
    async (_kind, current, reply) => {
      const reader = newReader();
      await publish(reader, HOSTS, 2, () => response(200, current, null));
      await publish(reader, HOSTS, 1, () => ordinary(HELD));

      const next = await publish(reader, HOSTS, 3, () => reply);
      expect(next.attempts).toEqual([conditional(HELD)]);
      expect(next.value).toEqual(current);
    },
  );

  it("costs one check on an old service after a late hinted install", async () => {
    const reader = await seeded();
    const older = held();
    const newer = held();
    const olderRead = reader.read(
      options(
        HOSTS,
        transport(older.step, () => response(200, HELD, null)).send,
      ),
    );
    await older.sent;
    const newerRead = reader.read(options(HOSTS, transport(newer.step).send));
    await newer.sent;
    older.reply(UNSUPPORTED);
    expect((await olderRead)?.commit()).toBe(true);
    newer.reply(unchanged(HELD));
    expect((await newerRead)?.commit()).toBe(true);

    const rolledBack = await accept(
      reader,
      HOSTS,
      () => UNSUPPORTED,
      () => response(200, HELD, null),
    );
    expect(rolledBack.attempts).toEqual([conditional(HELD), RECOVERY]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
  });
});

describe.each<[string, (reader: ListCheckReader) => void]>([
  ["replaceAt", (reader) => reader.replaceAt(HOSTS, NEXT, 3)],
  ["replace", (reader) => reader.replace(HOSTS, NEXT)],
])("ListCheckReader %s after an unsupported check", (_name, replace) => {
  it("does not send the parked recovery", async () => {
    const reader = await seeded();
    const parked = parkedRecovery(reader);
    await parked.waiting;
    replace(reader);

    parked.resume();
    expect(await parked.read).toBeNull();
    expect(parked.dispatched).toEqual([conditional(HELD)]);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
  });

  it("does not install a recovery already sent, or keep its hint", async () => {
    const reader = await seeded();
    const recovery = held();
    const wire = transport(() => UNSUPPORTED, recovery.step);
    const read = reader.read(options(HOSTS, wire.send));
    await recovery.sent;
    replace(reader);

    recovery.reply(ordinary(LATER));
    expect((await read)?.commit()).toBe(false);
    expect(await nextAttempt(reader, HOSTS)).toEqual(FIRST);
  });
});
