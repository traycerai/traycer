import { describe, expect, it } from "vitest";
import { replaceEqualDeep } from "@tanstack/react-query";
import { noteChangedRows } from "../changed-rows";
import { keepHeldSlice, keepHeldValues } from "../keep-held-values";

function table(titles: Readonly<Record<string, string>>) {
  return {
    allIds: Object.keys(titles),
    byId: Object.fromEntries(
      Object.entries(titles).map(([id, title]) => [
        id,
        { id, title, settings: { model: "m", tags: ["a", "b"] } },
      ]),
    ),
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe("keepHeldValues", () => {
  it("answers with the held value when nothing changed", () => {
    const held = table({ a: "A", b: "B" });
    expect(keepHeldValues(held, table({ a: "A", b: "B" }))).toBe(held);
  });

  it("keeps every part that did not change, down to a changed row's own parts", () => {
    const held = deepFreeze(table({ a: "A", b: "B" }));
    const next = deepFreeze(table({ a: "A", b: "Renamed" }));
    const kept = keepHeldValues(held, next);

    expect(kept).toEqual(next);
    expect(kept).not.toBe(held);
    expect(kept.allIds).toBe(held.allIds);
    expect(kept.byId.a).toBe(held.byId.a);
    expect(kept.byId.b).not.toBe(held.byId.b);
    expect(kept.byId.b.settings).toBe(held.byId.b.settings);
  });

  it("gives the new value itself where it holds nothing of the old one", () => {
    const next = { title: "New", tags: [1, 2] };
    expect(keepHeldValues({ title: "Old" }, next)).toBe(next);
    expect(keepHeldValues(undefined, next)).toBe(next);
  });

  it("keeps what comes before and after the part that changed", () => {
    const row = (title: string) => ({
      first: { a: 1 },
      list: [{ id: 1 }, { id: 2, title }, { id: 3 }],
      title,
      last: { b: 1 },
    });
    const held = deepFreeze(row("Old"));
    const next = deepFreeze(row("New"));
    const kept = keepHeldValues(held, next);

    expect(kept).toEqual(next);
    expect(kept.first).toBe(held.first);
    expect(kept.last).toBe(held.last);
    expect(kept.list[0]).toBe(held.list[0]);
    expect(kept.list[2]).toBe(held.list[2]);
  });

  it.each<readonly [string, unknown, unknown]>([
    ["a row added", table({ a: "A" }), table({ a: "A", b: "B" })],
    ["a row removed", table({ a: "A", b: "B" }), table({ b: "B" })],
    ["a list that grew", [{ id: 1 }], [{ id: 1 }, { id: 2 }]],
    ["a list that shrank", [{ id: 1 }, { id: 2 }], [{ id: 1 }]],
    ["a list in another order", [{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }]],
    ["a list where a record was", { a: { 0: "x" } }, { a: ["x"] }],
    ["null where a record was", { a: { b: 1 } }, { a: null }],
    ["a field that is now undefined", { a: 1 }, { a: undefined }],
    ["a field that is now missing", { a: undefined, b: 1 }, { b: 1 }],
    ["a field that is new and undefined", { b: 1 }, { a: undefined, b: 1 }],
    ["another key of the same count", { a: undefined }, { b: undefined }],
    ["a map, which it does not look into", { a: new Map() }, { a: new Map() }],
  ])("holds the new value and shares as before for %s", (_name, held, next) => {
    deepFreeze(held);
    deepFreeze(next);
    const kept = keepHeldValues(held, next);
    expect(kept).toStrictEqual(next);
    expect(kept === held).toBe(replaceEqualDeep(held, next) === held);
  });
});

describe("keepHeldSlice", () => {
  it("takes rows made from the held ones as they are", () => {
    const held = table({ a: "A", b: "B" });
    const byId = { ...held.byId, b: { ...held.byId.b, title: "Renamed" } };
    noteChangedRows(byId, held.byId, ["b"]);
    const kept = keepHeldSlice(held, { allIds: [...held.allIds], byId });

    expect(kept.byId).toBe(byId);
    expect(kept.allIds).toBe(held.allIds);
  });

  it("compares rows made from others than the held ones", () => {
    const held = table({ a: "A", b: "B" });
    const others = table({ a: "A", b: "Between" });
    const byId = { ...others.byId, b: { ...others.byId.b, title: "Renamed" } };
    noteChangedRows(byId, others.byId, ["b"]);
    const kept = keepHeldSlice(held, { ...others, byId });

    expect(kept).toEqual({ ...others, byId });
    expect(Object.values(kept.byId)[0]).toBe(held.byId.a);
  });
});
