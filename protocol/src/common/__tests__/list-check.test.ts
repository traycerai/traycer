import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hostListResponseSchema } from "../../host/host-status";
import {
  CHECK_BODY_BYTES,
  canonicalJsonStringify,
  listAnswerDigest,
  listCheckAnswerSchemas,
  listCheckFrameSchema,
  listCheckRequestSchemas,
  listRowTag,
} from "../list-check";

const HELD = {
  sandboxes: [
    { id: "a", n: 1 },
    { id: "b", n: null },
  ],
};
const BASE = "3goFzRhdX1akFhTTj1UaKCLfVwyxzO9J2W6ynre6Heo";
const MAP = "uDLTUacV2IpWw_BSslUpufhb4Gbz9Oql";
const RESULT = "YhWf5ZAexWaN80AgmHdekLSsDdTf5b2DWrRtEwihrcw";

const OPERATIONS = ["sandboxes", "chats", "status", "hosts"] as const;
type Operation = (typeof OPERATIONS)[number];

const QUERIES = {
  sandboxes: {},
  chats: {
    taskId: "task-1",
    includeTombstones: true,
    changes: { since: null },
  },
  status: { taskId: "task-1", ids: ["chat-2", "chat-1", "chat-2"] },
  hosts: { include: ["owner", "pqKey"], claimHostId: "host-1" },
};

const ROWS = {
  sandboxes: { sandboxes: [{ id: "s", extra: { kept: null, list: [0] } }] },
  chats: {
    chats: [{ chatId: "c", title: "", extra: { kept: false } }],
    tombstones: [{ chatId: "d", ownerUserId: "u", extra: 0 }],
  },
  status: { entries: [{ id: "c", state: "unknown", extra: null }] },
  hosts: { hosts: [{ hostId: "h", pqPublicKey: null, extra: ["x"] }] },
};

function request(op: Operation, check: object): object {
  return { ...QUERIES[op], check: { rev: 1, base: BASE, ...check } };
}

function answer(op: Operation, body: object): object {
  return {
    rev: 1,
    base: BASE,
    digest: BASE,
    ...(op === "chats" ? { changeCursor: "cursor-1" } : {}),
    ...body,
  };
}

function acceptsRequest(op: Operation, value: unknown): boolean {
  return listCheckRequestSchemas[op].safeParse(value).success;
}

function acceptsAnswer(op: Operation, value: unknown): boolean {
  return listCheckAnswerSchemas[op].safeParse(value).success;
}

function hashBytes(
  purpose: "row" | "answer",
  op: Operation,
  canonicalQuery: string,
  canonicalValue: string,
): Buffer {
  return createHash("sha256")
    .update(
      `["traycer-list",1,"${op}","${purpose}",${canonicalQuery},${canonicalValue}]`,
      "utf8",
    )
    .digest();
}

describe("canonicalJsonStringify", () => {
  it("sorts members by UTF-16 code units at every depth", () => {
    expect(
      canonicalJsonStringify({
        "\uffff": 1,
        "\ud800\udc00": 2,
        b: [{ z: 1, a: 2 }, []],
        aa: {},
        a: 3,
        "2": 4,
        "10": 5,
      }),
    ).toBe(
      '{"10":5,"2":4,"a":3,"aa":{},"b":[{"a":2,"z":1},[]],"\ud800\udc00":2,"\uffff":1}',
    );
  });

  it("keeps array order and distinguishes missing from null and falsy values", () => {
    expect(
      canonicalJsonStringify({
        gone: undefined,
        holes: [3, undefined, , 1],
        values: [null, false, 0, ""],
      }),
    ).toBe('{"holes":[3,null,null,1],"values":[null,false,0,""]}');
  });

  it("spells numbers as ECMAScript does and rejects non-finite ones", () => {
    expect(
      canonicalJsonStringify([-0, 1.0, 1e-6, 1e-7, 1e20, 1e21, -1.5]),
    ).toBe("[0,1,0.000001,1e-7,100000000000000000000,1e+21,-1.5]");
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(() => canonicalJsonStringify({ value })).toThrow();
    }
  });

  it("escapes only what JSON.stringify escapes and never normalizes", () => {
    expect(
      canonicalJsonStringify(
        '"\\/\b\t\n\f\r\u0000\u001f\u2028\u2029\ud83d\ude00\udc00\ud800',
      ),
    ).toBe(
      '"\\"\\\\/\\b\\t\\n\\f\\r\\u0000\\u001f\u2028\u2029\ud83d\ude00\\udc00\\ud800"',
    );
    expect(canonicalJsonStringify(["\u00e9", "e\u0301"])).toBe(
      '["\u00e9","e\u0301"]',
    );
  });
});

describe("list check hashes", () => {
  it("reproduces the contract's sandbox vector", () => {
    expect(listAnswerDigest("sandboxes", {}, HELD)).toBe(BASE);
    expect(
      HELD.sandboxes.map((row) => listRowTag("sandboxes", {}, row)).join(""),
    ).toBe(MAP);
    expect(
      listAnswerDigest(
        "sandboxes",
        {},
        {
          sandboxes: [{ id: "c", n: 2 }, HELD.sandboxes[0]],
        },
      ),
    ).toBe(RESULT);
  });

  it("binds purpose, operation and canonical query over UTF-8 bytes", () => {
    const id = "\u00e9\ud83d\ude00";
    const query = { include: ["b", "a"], claimHostId: "h" };
    const canonicalQuery = '{"claimHostId":"h","include":["b","a"]}';
    const row = { n: -0, hostId: id };
    const canonicalRow = `{"hostId":"${id}","n":0}`;

    expect(listRowTag("hosts", query, row)).toBe(
      hashBytes("row", "hosts", canonicalQuery, canonicalRow)
        .subarray(0, 12)
        .toString("base64url"),
    );
    expect(listAnswerDigest("hosts", query, { hosts: [row] })).toBe(
      hashBytes(
        "answer",
        "hosts",
        canonicalQuery,
        `{"hosts":[${canonicalRow}]}`,
      ).toString("base64url"),
    );
  });

  it("ignores member order but not presence, array order or scope", () => {
    const original = listAnswerDigest(
      "hosts",
      { include: ["a", "b"] },
      { x: 1, y: [1, 2] },
    );

    expect(
      listAnswerDigest("hosts", { include: ["a", "b"] }, { y: [1, 2], x: 1 }),
    ).toBe(original);
    const different = [
      listAnswerDigest(
        "sandboxes",
        { include: ["a", "b"] },
        { x: 1, y: [1, 2] },
      ),
      listAnswerDigest("hosts", { include: ["b", "a"] }, { x: 1, y: [1, 2] }),
      listAnswerDigest("hosts", {}, { x: 1, y: [1, 2] }),
      listAnswerDigest("hosts", { include: ["a", "b"] }, { x: 1, y: [2, 1] }),
      listAnswerDigest(
        "hosts",
        { include: ["a", "b"] },
        { x: 1, y: [1, 2], z: null },
      ),
    ];
    expect(new Set([original, ...different]).size).toBe(different.length + 1);
  });
});

describe("list check request schemas", () => {
  it.each(OPERATIONS)("accepts a digest-only %s request unchanged", (op) => {
    const value = request(op, {});
    expect(listCheckRequestSchemas[op].parse(value)).toEqual(value);
  });

  it.each(["sandboxes", "hosts"] as const)(
    "accepts an empty or whole-tag map for %s",
    (op) => {
      for (const map of ["", MAP.slice(0, 16), MAP]) {
        const value = request(op, { map });
        expect(listCheckRequestSchemas[op].parse(value)).toEqual(value);
      }
    },
  );

  it.each(["chats", "status"] as const)("rejects a map for %s", (op) => {
    expect(acceptsRequest(op, request(op, { map: "" }))).toBe(false);
    expect(acceptsRequest(op, request(op, { map: MAP }))).toBe(false);
  });

  it.each(OPERATIONS)("keeps the %s envelope strict", (op) => {
    const invalid = [
      QUERIES[op],
      { ...request(op, {}), extra: 1 },
      request(op, { extra: 1 }),
      request(op, { rev: 2 }),
      request(op, { rev: "1" }),
      request(op, { base: undefined }),
      request(op, { base: `${BASE}=` }),
      request(op, { base: BASE.slice(1) }),
      request(op, { base: `${BASE}A` }),
      // Same 32 bytes as BASE under a lenient decoder: nonzero spare bits.
      request(op, { base: `${BASE.slice(0, -1)}p` }),
      request(op, { base: `+${BASE.slice(1)}` }),
      request(op, { base: ` ${BASE.slice(1)}` }),
    ];
    expect(invalid.filter((value) => acceptsRequest(op, value))).toEqual([]);
  });

  it("rejects partial tags and non-base64url maps", () => {
    const maps = [
      MAP.slice(0, 15),
      MAP.slice(0, 17),
      MAP.slice(0, 31),
      `${MAP}A`,
      `=${MAP.slice(1)}`,
      `/${MAP.slice(1)}`,
      null,
    ];
    expect(
      maps.filter((map) =>
        acceptsRequest("sandboxes", request("sandboxes", { map })),
      ),
    ).toEqual([]);
  });

  it("serializes the contract's request with canonical key order", () => {
    const value = listCheckRequestSchemas.sandboxes.parse(
      request("sandboxes", { map: MAP }),
    );
    expect(canonicalJsonStringify(value)).toBe(
      `{"check":{"base":"${BASE}","map":"${MAP}","rev":1}}`,
    );
  });

  it.each([
    [400, 6_481],
    [2_000, 32_081],
    [2_042, 32_753],
    [2_043, 32_769],
  ])("sizes a %i-row map request at %i bytes", (rows, bytes) => {
    const body = canonicalJsonStringify(
      request("sandboxes", { map: MAP.slice(0, 16).repeat(rows) }),
    );
    expect(Buffer.byteLength(body, "utf8")).toBe(bytes);
    expect(bytes <= CHECK_BODY_BYTES).toBe(rows <= 2_042);
  });

  it("enforces each operation's query", () => {
    const check = { rev: 1, base: BASE };
    const chats = QUERIES.chats;
    const status = QUERIES.status;
    const valid: [Operation, object][] = [
      ["sandboxes", { hostId: "h".repeat(36) }],
      ["status", { ...status, ids: Array.from({ length: 200 }, () => "c") }],
      ["status", { ...status, ids: ["c".repeat(36)] }],
      ["hosts", {}],
      ["hosts", { include: "owner,pqKey" }],
    ];
    const invalid: [Operation, object][] = [
      ["sandboxes", { hostId: "" }],
      ["sandboxes", { hostId: "h".repeat(37) }],
      ["chats", { ...chats, includeTombstones: false }],
      ["chats", { ...chats, changes: { since: "cursor-1" } }],
      ["chats", { ...chats, changes: undefined }],
      ["chats", { ...chats, taskId: undefined }],
      ["chats", { ...chats, limit: 10 }],
      ["status", { ...status, ids: [] }],
      ["status", { ...status, ids: Array.from({ length: 201 }, () => "c") }],
      ["status", { ...status, ids: [""] }],
      ["status", { ...status, ids: ["c".repeat(37)] }],
      ["status", { ...status, taskId: undefined }],
      ["hosts", { include: [1] }],
      ["hosts", { claimHostId: null }],
    ];
    for (const [op, query] of valid) {
      expect(acceptsRequest(op, { ...query, check }), op).toBe(true);
    }
    for (const [op, query] of invalid) {
      expect(
        acceptsRequest(op, { ...query, check }),
        `${op} ${JSON.stringify(query)}`,
      ).toBe(false);
    }
  });
});

describe("list check frame schema", () => {
  it("reads only the revision, so a future frame is seen before strict v1", () => {
    const future = {
      future: true,
      check: { rev: 2, base: 7, cursor: "next" },
    };
    expect(listCheckFrameSchema.parse(future)).toEqual({ check: { rev: 2 } });
    for (const op of OPERATIONS) {
      expect(acceptsRequest(op, future), op).toBe(false);
    }
  });

  it("rejects a malformed frame or revision", () => {
    const invalid = [
      null,
      [],
      {},
      { check: null },
      { check: [] },
      { check: {} },
      ...[0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1].map((rev) => ({
        check: { rev },
      })),
    ];
    expect(
      invalid.filter((value) => listCheckFrameSchema.safeParse(value).success),
    ).toEqual([]);
  });
});

describe("list check compatibility with the ordinary read", () => {
  const ordinary = { hosts: [] };

  it("keeps ordinary requests and responses out of the conditional schemas", () => {
    expect(acceptsRequest("hosts", QUERIES.hosts)).toBe(false);
    expect(acceptsAnswer("hosts", ordinary)).toBe(false);
  });

  it("keeps the envelope out of the old reader, whose schema takes its data", () => {
    const whole = listCheckAnswerSchemas.hosts.parse(
      answer("hosts", { kind: "whole", data: ordinary }),
    );
    expect(hostListResponseSchema.safeParse(whole).success).toBe(false);
    expect(
      hostListResponseSchema.parse(whole.kind === "whole" && whole.data),
    ).toEqual(ordinary);
  });
});

describe("list check answer schemas", () => {
  it.each(OPERATIONS)("keeps an unknown sibling in whole %s data", (op) => {
    const value = answer(op, {
      kind: "whole",
      data: { ...ROWS[op], future: { kept: null, list: [0] } },
    });
    expect(listCheckAnswerSchemas[op].parse(value)).toEqual(value);
  });

  it("rejects reserved paging and sharing members in chat data", () => {
    const reserved = ["delta", "nextCursor", "changeCursor", "sharingDefault"];
    expect(
      reserved.filter((key) =>
        acceptsAnswer(
          "chats",
          answer("chats", {
            kind: "whole",
            data: { ...ROWS.chats, [key]: null },
          }),
        ),
      ),
    ).toEqual([]);
  });

  it("leaves an ISO-looking title and unknown row fields as sent", () => {
    const value = answer("chats", {
      kind: "whole",
      data: {
        chats: [
          {
            chatId: "c",
            title: "2026-12-29T00:00:00.000Z",
            future: { at: "2026-12-29T00:00:00.000Z", none: null },
          },
        ],
        tombstones: [],
      },
    });
    expect(listCheckAnswerSchemas.chats.parse(value)).toEqual(value);
  });

  it.each(OPERATIONS)(
    "passes whole %s rows through and accepts unchanged",
    (op) => {
      for (const value of [
        answer(op, { kind: "whole", data: ROWS[op] }),
        answer(op, { kind: "unchanged" }),
      ]) {
        expect(listCheckAnswerSchemas[op].parse(value)).toEqual(value);
      }
    },
  );

  it.each(["sandboxes", "hosts"] as const)(
    "accepts %s patches of slots and whole rows",
    (op) => {
      const row =
        op === "sandboxes" ? ROWS.sandboxes.sandboxes[0] : ROWS.hosts.hosts[0];
      for (const order of [[], [row, 0, Number.MAX_SAFE_INTEGER]]) {
        const value = answer(op, { kind: "patch", order });
        expect(listCheckAnswerSchemas[op].parse(value)).toEqual(value);
      }
      const slots = [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, null, "0", [0], {}];
      expect(
        slots.filter((slot) =>
          acceptsAnswer(op, answer(op, { kind: "patch", order: [slot] })),
        ),
      ).toEqual([]);
    },
  );

  it.each(["chats", "status"] as const)("has no patch shape for %s", (op) => {
    expect(acceptsAnswer(op, answer(op, { kind: "patch", order: [] }))).toBe(
      false,
    );
  });

  it.each(OPERATIONS)("keeps the %s envelope strict", (op) => {
    const unchanged = answer(op, { kind: "unchanged" });
    const invalid = [
      { ...unchanged, extra: 1 },
      { ...unchanged, data: ROWS[op] },
      { ...unchanged, rev: 2 },
      { ...unchanged, kind: "not-modified" },
      { ...unchanged, base: undefined },
      { ...unchanged, digest: undefined },
      { ...unchanged, digest: `${RESULT}=` },
      { ...unchanged, digest: `${RESULT.slice(0, -1)}x` },
      answer(op, { kind: "whole" }),
    ];
    expect(invalid.filter((value) => acceptsAnswer(op, value))).toEqual([]);
  });

  it("requires a usable cursor on every chat answer and on no other", () => {
    for (const body of [
      { kind: "unchanged" },
      { kind: "whole", data: ROWS.chats },
    ]) {
      for (const changeCursor of [undefined, null, "", "c".repeat(129)]) {
        expect(
          acceptsAnswer("chats", { ...answer("chats", body), changeCursor }),
        ).toBe(false);
      }
      expect(
        acceptsAnswer("chats", {
          ...answer("chats", body),
          changeCursor: "c".repeat(128),
        }),
      ).toBe(true);
    }
    for (const op of ["sandboxes", "status", "hosts"] as const) {
      expect(
        acceptsAnswer(op, {
          ...answer(op, { kind: "unchanged" }),
          changeCursor: "cursor-1",
        }),
      ).toBe(false);
    }
  });

  it("requires each operation's row identity in whole data", () => {
    const invalid: [Operation, object][] = [
      ["sandboxes", { sandboxes: [{ hostId: "s" }] }],
      ["sandboxes", { sandboxes: [{ id: "" }] }],
      ["hosts", { hosts: [{ id: "h" }] }],
      ["hosts", { hosts: [{ hostId: "" }] }],
      ["chats", { chats: [{ id: "c" }], tombstones: [] }],
      ["chats", { chats: [{ chatId: "" }], tombstones: [] }],
      ["chats", { chats: [], tombstones: [{ chatId: "d" }] }],
      ["chats", { chats: [], tombstones: [{ ownerUserId: "u" }] }],
      ["chats", { chats: [], tombstones: [{ chatId: "d", ownerUserId: "" }] }],
      ["chats", { chats: [] }],
      ["status", { entries: [{ state: "unknown" }] }],
      ["status", { entries: [{ id: "" }] }],
    ];
    for (const [op, data] of invalid) {
      expect(
        acceptsAnswer(op, answer(op, { kind: "whole", data })),
        `${op} ${JSON.stringify(data)}`,
      ).toBe(false);
    }
  });
});
