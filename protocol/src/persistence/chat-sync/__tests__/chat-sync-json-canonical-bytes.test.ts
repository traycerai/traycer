import {
  canonicalizeJsonObject,
  canonicalizeJsonValue,
  canonicalJsonStringify,
  type JsonObject,
  type JsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

/**
 * The canonical string is what a publisher hashes, so the stored digests of
 * every head, shard and draft depend on these bytes. Each expected string
 * below was written by the canonicalizer as it stood before it stopped
 * calling `Object.defineProperty` for every key, and the generated values
 * are compared with that earlier rebuild, kept here as the reference.
 */

function parsed(text: string): JsonValue {
  const value: JsonValue = JSON.parse(text);
  return value;
}

/** The rebuild as it was: one `Object.defineProperty` per key. */
function earlierRebuild(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((entry) => earlierRebuild(entry));
  if (typeof value !== "object" || value === null) return value;
  const canonical: JsonObject = Object.create(null);
  for (const key of Object.getOwnPropertyNames(value).sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) continue;
    Object.defineProperty(canonical, key, {
      value: earlierRebuild(descriptor.value),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return canonical;
}

/**
 * Everything `JSON.stringify` does not show of a rebuilt value: each object's
 * prototype, its own keys in their order, and each key's descriptor.
 */
function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) {
    return [
      "array",
      Object.getPrototypeOf(value) === Array.prototype,
      value.map((entry) => shapeOf(entry)),
    ];
  }
  if (typeof value === "object" && value !== null) {
    return [
      "object",
      Object.getPrototypeOf(value) === null,
      Reflect.ownKeys(value).map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return [
          String(key),
          descriptor?.enumerable,
          descriptor?.writable,
          descriptor?.configurable,
          descriptor?.get === undefined && descriptor?.set === undefined,
          shapeOf(descriptor?.value),
        ];
      }),
    ];
  }
  return ["plain", typeof value, Object.is(value, -0) ? "-0" : String(value)];
}

const KEYS = [
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "toJSON",
  "then",
  "length",
  "0",
  "1",
  "2",
  "10",
  "01",
  "-1",
  "1.5",
  "4294967294",
  "4294967295",
  "",
  " ",
  "a",
  "A",
  "b",
  "\u00e9",
  "e\u0301",
  "\ud800",
  "\udc00",
  "\ud83d\ude00",
  "\uff5e",
  "\u0000",
  '"',
  "\\",
  "\n",
  "\u2028",
];

const LEAVES: readonly JsonValue[] = [
  null,
  true,
  false,
  0,
  -0,
  1,
  -1,
  0.1,
  1e21,
  1e-7,
  5e-324,
  1.7976931348623157e308,
  9007199254740991,
  "",
  "a",
  "\ud800",
  "a\udfffb",
  "\ud83d\ude00",
  "\u0000\u001f",
  '"\\/\b\f\n\r\t',
  "\u2028\u2029",
];

/** A repeatable stream of numbers in [0, 1): the same values on every run. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

function generated(next: () => number, depth: number): JsonValue {
  const roll = next();
  if (depth > 5 || roll < 0.25) {
    return LEAVES[Math.floor(next() * LEAVES.length)] ?? null;
  }
  if (roll < 0.5) {
    const entries: JsonValue[] = [];
    const count = Math.floor(next() * 5);
    for (let index = 0; index < count; index += 1) {
      entries.push(generated(next, depth + 1));
    }
    return entries;
  }
  // Built with `defineProperty`, so that `__proto__` is an own key here, as it
  // is in what `JSON.parse` returns.
  const object: JsonObject = next() < 0.2 ? Object.create(null) : {};
  const count = Math.floor(next() * 8);
  for (let index = 0; index < count; index += 1) {
    Object.defineProperty(
      object,
      KEYS[Math.floor(next() * KEYS.length)] ?? "a",
      {
        value: generated(next, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      },
    );
  }
  return object;
}

describe("the canonical string keeps its bytes", () => {
  it.each<[string, JsonValue, string]>([
    [
      "keys in an odd order",
      parsed('{"b":1,"a":2,"C":3,"":4,"aa":5,"B":6,"_":7,"~":8," ":9}'),
      '{"":4," ":9,"B":6,"C":3,"_":7,"a":2,"aa":5,"b":1,"~":8}',
    ],
    [
      "keys that look like array indices",
      parsed(
        '{"b":1,"10":2,"9":3,"a":4,"01":5,"-1":6,"4294967295":7,"4294967294":8,"1.5":9,"0":10}',
      ),
      '{"0":10,"9":3,"10":2,"4294967294":8,"-1":6,"01":5,"1.5":9,"4294967295":7,"a":4,"b":1}',
    ],
    [
      "an own __proto__ key at three depths",
      parsed(
        '{"z":1,"__proto__":{"b":1,"a":{"__proto__":null}},"constructor":2,"a":[{"__proto__":[]}]}',
      ),
      '{"__proto__":{"a":{"__proto__":null},"b":1},"a":[{"__proto__":[]}],"constructor":2,"z":1}',
    ],
    [
      "keys beyond ASCII, sorted by UTF-16 code unit",
      parsed(
        '{"\\uff5e":1,"\\ud83d\\ude00":2,"\\u00e9":3,"e\\u0301":4,"\\ud800":5,"\\udc00":6,"z":7}',
      ),
      '{"e\u0301":4,"z":7,"\u00e9":3,"\\ud800":5,"\ud83d\ude00":2,"\\udc00":6,"\uff5e":1}',
    ],
    [
      "numbers at the edges",
      [
        0,
        -0,
        1,
        -1,
        0.1 + 0.2,
        1e21,
        1e-7,
        5e-324,
        1.7976931348623157e308,
        2 ** 53,
        -9007199254740991,
        123456789.12345679,
        1e100,
      ],
      "[0,0,1,-1,0.30000000000000004,1e+21,1e-7,5e-324,1.7976931348623157e+308,9007199254740992,-9007199254740991,123456789.12345679,1e+100]",
    ],
    [
      "escapes in keys and in text",
      {
        text: "\"\\/\b\f\n\r\t\u0000\u001f\u007f\u2028\u2029<>&'",
        "\n": "\u0001",
        '"': "q",
        "\\": "b",
      },
      '{"\\n":"\\u0001","\\"":"q","\\\\":"b","text":"\\"\\\\/\\b\\f\\n\\r\\t\\u0000\\u001f\u007f\u2028\u2029<>&\'"}',
    ],
    [
      "lone surrogates",
      {
        high: "\ud800",
        low: "\udfff",
        inside: "a\ud800b",
        pair: "\ud83d\ude00",
        reversed: "\udc00\ud800",
      },
      '{"high":"\\ud800","inside":"a\\ud800b","low":"\\udfff","pair":"\ud83d\ude00","reversed":"\\udc00\\ud800"}',
    ],
    [
      "empty and nested values",
      parsed(
        '{"o":{},"a":[],"n":null,"s":"","f":false,"deep":[[],{},[{}],{"x":[]},[[[{"b":{"d":1,"c":2},"a":null}]]]]}',
      ),
      '{"a":[],"deep":[[],{},[{}],{"x":[]},[[[{"a":null,"b":{"c":2,"d":1}}]]]],"f":false,"n":null,"o":{},"s":""}',
    ],
  ])("writes %s as it always did", (_name, value, expected) => {
    expect(canonicalJsonStringify(value)).toBe(expected);
    expect(JSON.stringify(canonicalizeJsonValue(value))).toBe(expected);
  });

  it("writes a message of more than 16 MiB as it always did", () => {
    const written = canonicalJsonStringify({
      z: "tail",
      text: "0123456789abcdef".repeat((17 * 1024 * 1024) / 16),
      a: { c: 1, b: "\u00e9".repeat(1000) },
    });

    expect(written.length).toBe(17_826_833);
    expect(createHash("sha256").update(written, "utf8").digest("hex")).toBe(
      "bcc7c2f9618b409b4d6f8f070a16676e185828795218b860e302263b8088ecdc",
    );
  });

  it("writes 20,000 generated values as the earlier rebuild did, and builds the same objects", () => {
    const next = sequence(20261225);
    let withProtoKey = 0;

    for (let index = 0; index < 20_000; index += 1) {
      const value = generated(next, 0);
      const rebuilt = canonicalizeJsonValue(value);
      const earlier = earlierRebuild(value);
      const written = JSON.stringify(rebuilt);
      if (written.includes('"__proto__"')) withProtoKey += 1;

      expect(written).toBe(JSON.stringify(earlier));
      expect(shapeOf(rebuilt)).toEqual(shapeOf(earlier));
    }

    // The generator really reaches the key the rebuild exists for.
    expect(withProtoKey).toBeGreaterThan(1_000);
  });

  it("gives a rebuilt object no prototype and each key as a plain own property, __proto__ included", () => {
    const value = parsed(
      '{"b":1,"__proto__":{"y":1,"x":2},"a":[{"d":1,"c":2}]}',
    );
    const before = JSON.stringify(value);

    const rebuilt = canonicalizeJsonObject(
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? value
        : {},
    );

    expect(Object.getPrototypeOf(rebuilt)).toBeNull();
    expect(Object.getOwnPropertyNames(rebuilt)).toEqual([
      "__proto__",
      "a",
      "b",
    ]);
    expect(Object.getOwnPropertyDescriptor(rebuilt, "__proto__")).toEqual({
      value: { x: 2, y: 1 },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(shapeOf(rebuilt)).toEqual(shapeOf(earlierRebuild(value)));
    // The value handed in is read, never changed.
    expect(JSON.stringify(value)).toBe(before);
  });

  it("reads each key's own value and never calls a getter, for a value that is not JSON either", () => {
    let calls = 0;
    const withGetter: JsonObject = { a: 1 };
    Object.defineProperty(withGetter, "g", {
      get: () => {
        calls += 1;
        return 7;
      },
      enumerable: true,
      configurable: true,
    });
    const withHidden: JsonObject = { a: 1 };
    Object.defineProperty(withHidden, "h", { value: 2, enumerable: false });

    expect(canonicalJsonStringify(withGetter)).toBe('{"a":1}');
    expect(calls).toBe(0);
    expect(canonicalJsonStringify(withHidden)).toBe('{"a":1,"h":2}');
    expect(shapeOf(canonicalizeJsonObject(withGetter))).toEqual(
      shapeOf(earlierRebuild(withGetter)),
    );
  });
});
