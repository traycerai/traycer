import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadCache } from "../reads";

const accountLeft = vi.hoisted((): (() => void)[] => []);

vi.mock("../../../../auth/account-scope", () => ({
  onAccountLeft: (forget: () => void) => {
    accountLeft.push(forget);
  },
}));

function cacheOf(options: {
  readonly limit: number;
  readonly fresh: number | null;
}): ReadCache<string> {
  return new ReadCache<string>({
    limit: options.limit,
    weigh: (value) => value.length,
    fresh: () => options.fresh,
  });
}

function loads(value: string) {
  return vi.fn(() => Promise.resolve(value));
}

function leaveAccount() {
  for (const forget of accountLeft) forget();
}

describe("ReadCache", () => {
  beforeEach(() => {
    accountLeft.length = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not load a key again once it was read", async () => {
    const cache = cacheOf({ limit: 100, fresh: null });
    const load = loads("value");

    await cache.read("key", load);

    await expect(cache.read("key", load)).resolves.toBe("value");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shares one load between two reads at once", async () => {
    const cache = cacheOf({ limit: 100, fresh: null });
    const load = loads("value");

    const both = Promise.all([
      cache.read("key", load),
      cache.read("key", load),
    ]);

    await expect(both).resolves.toEqual(["value", "value"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failed load", async () => {
    const cache = cacheOf({ limit: 100, fresh: null });

    await expect(
      cache.read("key", () => Promise.reject(new Error("unavailable"))),
    ).rejects.toThrow("unavailable");

    await expect(cache.read("key", loads("value"))).resolves.toBe("value");
  });

  it("drops the oldest once the weight passes the limit", async () => {
    const cache = cacheOf({ limit: 10, fresh: null });

    await cache.read("first", loads("aaaa"));
    await cache.read("second", loads("bbbb"));
    await cache.read("third", loads("cccc"));

    expect(cache.peek("first")).toBeNull();
    expect(cache.peek("second")).toBe("bbbb");
    expect(cache.peek("third")).toBe("cccc");
  });

  it("counts a value that was read again as new", async () => {
    const cache = cacheOf({ limit: 10, fresh: null });

    await cache.read("first", loads("aaaa"));
    await cache.read("second", loads("bbbb"));
    await cache.read("first", loads("aaaa"));
    await cache.read("third", loads("cccc"));

    expect(cache.peek("first")).toBe("aaaa");
    expect(cache.peek("second")).toBeNull();
  });

  it("loads again once a value is past its fresh time", async () => {
    const cache = cacheOf({ limit: 100, fresh: 1_000 });
    await cache.read("key", loads("old"));

    vi.advanceTimersByTime(999);
    await expect(cache.read("key", loads("new"))).resolves.toBe("old");

    vi.advanceTimersByTime(1);
    await expect(cache.read("key", loads("new"))).resolves.toBe("new");
  });

  it("forgets a stored value once the account leaves", async () => {
    const cache = cacheOf({ limit: 100, fresh: null });
    await cache.read("key", loads("old"));

    leaveAccount();

    expect(cache.peek("key")).toBeNull();
    await expect(cache.read("key", loads("new"))).resolves.toBe("new");
  });

  it("answers a read that outlives its account without keeping it", async () => {
    const cache = cacheOf({ limit: 100, fresh: null });
    const running = cache.read("key", loads("value"));

    leaveAccount();

    await expect(running).resolves.toBe("value");
    expect(cache.peek("key")).toBeNull();
  });
});
