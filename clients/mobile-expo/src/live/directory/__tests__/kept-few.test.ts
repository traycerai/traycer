import { describe, expect, it, vi } from "vitest";
import { keptFew } from "../kept-few";

interface Value {
  readonly key: string;
  shown: boolean;
  idle(): boolean;
}

function cache() {
  const held = new Map<string, Value>();
  const drop = vi.fn<(value: Value) => void>();
  const get = (key: string): Value =>
    keptFew(
      held,
      key,
      () => ({
        key,
        shown: false,
        idle() {
          return !this.shown;
        },
      }),
      drop,
    );
  const dropped = () => drop.mock.calls.map(([value]) => value.key);
  return { held, get, dropped };
}

const SIX = ["a", "b", "c", "d", "e", "f"];

describe("keptFew", () => {
  it("makes a value once", () => {
    const { get } = cache();
    expect(get("a")).toBe(get("a"));
  });

  it("drops the one asked for longest ago past six", () => {
    const { held, get, dropped } = cache();
    for (const key of SIX) get(key);
    get("a");
    get("g");
    expect(dropped()).toEqual(["b"]);
    expect([...held.keys()]).toEqual(["c", "d", "e", "f", "a", "g"]);
  });

  it("never drops one that still shows", () => {
    const { held, get, dropped } = cache();
    get("a").shown = true;
    for (const key of SIX.slice(1)) get(key);
    get("g");
    expect(dropped()).toEqual(["b"]);
    expect(held.has("a")).toBe(true);
  });

  it("holds more than six while all of them show", () => {
    const { held, get, dropped } = cache();
    for (const key of [...SIX, "g"]) get(key).shown = true;
    expect(held.size).toBe(7);
    expect(dropped()).toEqual([]);
  });
});
