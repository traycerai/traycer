import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { hashAppQueryKey } from "../query-key-hash";

function ownerMap(size: number, reverse: boolean): Record<string, number> {
  const entries = Array.from({ length: size }, (_, index): [string, number] => [
    `owner-${String(index).padStart(4, "0")}`,
    index,
  ]);
  return Object.fromEntries(reverse ? entries.reverse() : entries);
}

function longKey(): QueryKey {
  return ["indicators", "host", { owners: ownerMap(200, true), scope: "a" }];
}

const SHORT_KEY: QueryKey = ["chat", { b: 2, a: 1 }];

// The hash the key gets with no per-array holding: a fresh copy each call.
function uncachedHash(key: QueryKey): string {
  return hashAppQueryKey(structuredClone(key));
}

it("hashes a short key with its object keys sorted", () => {
  expect(hashAppQueryKey(SHORT_KEY)).toBe('["chat",{"a":1,"b":2}]');
  expect(hashAppQueryKey(SHORT_KEY)).toBe(uncachedHash(SHORT_KEY));
});

it("gives a long key the same hash on every call as an uncached copy", () => {
  const key = longKey();
  const expected = uncachedHash(key);

  expect(expected.length).toBeGreaterThanOrEqual(512);
  expect(hashAppQueryKey(key)).toBe(expected);
  expect(hashAppQueryKey(key)).toBe(expected);
});

it("hashes distinct arrays with equal contents the same, whatever the object key order", () => {
  const a = longKey();
  const b = [
    "indicators",
    "host",
    { scope: "a", owners: ownerMap(200, false) },
  ];

  expect(a).not.toBe(b);
  expect(hashAppQueryKey(a)).toBe(hashAppQueryKey(b));
});

it("hashes a long key whose contents differ differently", () => {
  const a = longKey();
  const b = ["indicators", "host", { owners: ownerMap(200, true), scope: "b" }];

  expect(hashAppQueryKey(a)).not.toBe(hashAppQueryKey(b));
});

it("shares one cache entry between queries with equal long keys", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { queryKeyHashFn: hashAppQueryKey } },
  });
  const a = longKey();
  const b = [
    "indicators",
    "host",
    { scope: "a", owners: ownerMap(200, false) },
  ];

  client.setQueryData(a, "first");
  client.setQueryData(b, "second");

  expect(client.getQueryCache().getAll()).toHaveLength(1);
  expect(client.getQueryData(a)).toBe("second");
});
