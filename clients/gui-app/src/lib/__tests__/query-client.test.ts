import {
  MutationObserver,
  onlineManager,
  QueryCache,
  QueryClient,
  type QueryFilters,
  QueryObserver,
} from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { RpcErrorCode } from "@traycer/protocol/framework";
import { createAppQueryClient } from "@/lib/query-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

// Regression coverage for the wake-from-sleep freeze: Chromium can report
// `navigator.onLine === false` indefinitely after an OS sleep/wake in the
// desktop shell, and under TanStack's default `networkMode: "online"` that
// silently parked every query (`fetchStatus: "paused"`) and every mutation
// (paused-pending) until the app was relaunched - send / next-steps buttons
// went inert while the stream layer (wired to the OS resume pulse) kept
// flowing. The app's `networkMode: "always"` default must keep both running
// regardless of what the browser thinks connectivity is; host RPCs target the
// loopback host anyway.
describe("createAppQueryClient while the browser reports offline", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it("still fetches queries", async () => {
    onlineManager.setOnline(false);
    const client = createAppQueryClient();
    const result = await client.fetchQuery({
      queryKey: ["offline-regression", "query"],
      queryFn: () => Promise.resolve("fetched"),
    });
    expect(result).toBe("fetched");
    expect(
      client.getQueryCache().find({
        queryKey: ["offline-regression", "query"],
      })?.state.fetchStatus,
    ).not.toBe("paused");
  });

  it("still runs mutations instead of pausing them", async () => {
    onlineManager.setOnline(false);
    const client = createAppQueryClient();
    const observer = new MutationObserver(client, {
      mutationFn: () => Promise.resolve("sent"),
    });
    const mutation = observer.mutate();
    // The paused-pending state is the dead-button symptom: `mutate()` accepted
    // the click but nothing will ever run until connectivity is re-reported.
    expect(observer.getCurrentResult().isPaused).toBe(false);
    await expect(mutation).resolves.toBe("sent");
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Runs a failing query through the real client and returns the `error` object
 * the app-wide `onError` actually emitted, parsed back out of the structured
 * console line. No mocking of the logger: what this asserts is exactly the text
 * a support log would carry.
 */
async function loggedErrorFieldsForQueryFailure(
  failure: Error,
): Promise<Record<string, unknown>> {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const client = createAppQueryClient();
    await client
      .fetchQuery({
        // `failure` belongs in the key because `queryFn` closes over it. The
        // name is carried too: keys hash through `JSON.stringify`, an `Error`
        // serializes to `{}`, and without it both cases would collide on one
        // cache entry.
        queryKey: ["failure-logging", failure.name, failure],
        queryFn: () => Promise.reject(failure),
        retry: false,
      })
      .catch(() => undefined);
    const line = warn.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .find((text) => text.includes("[query] request failed"));
    if (line === undefined) {
      throw new Error("the query failure was never logged");
    }
    const parsed: unknown = JSON.parse(line.slice(line.indexOf("{")));
    if (!isRecord(parsed) || !isRecord(parsed.fields)) {
      throw new Error("the logged line carried no fields");
    }
    const described = parsed.fields.error;
    if (!isRecord(described)) {
      throw new Error("the logged fields carried no error");
    }
    return described;
  } finally {
    warn.mockRestore();
  }
}

// This callback fires BEFORE a hook's own `onError`, so what it records is what
// a support log actually carries - and it cannot be undone downstream.
//
// A `HostRpcError` must be logged in FULL: summarizing it reduced every report
// to `{ name: "HostRpcError", messageLength: 198, stack: null }`, which is why
// traycerai/traycer#1556 could not be diagnosed from its own logs.
//
// Everything else must stay SUMMARIZED. Six hooks feeding this cache
// deliberately call `appLogger.errorSummary` in their own `onError` because
// their messages quote the user - `use-epic-export-artifacts-mutation` throws
// `"<artifact.title>" is still loading.`. A global full log defeats all six,
// and it does so silently, which is how it shipped the first time.
describe("createAppQueryClient failure logging", () => {
  it("summarizes a non-host error whose message quotes the user", async () => {
    const described = await loggedErrorFieldsForQueryFailure(
      new Error("“Q3 revenue teardown” is still loading."),
    );
    expect(described.message).toBeUndefined();
    expect(described.stack).toBeNull();
    expect(described.messageLength).toBe(
      "“Q3 revenue teardown” is still loading.".length,
    );
    expect(JSON.stringify(described)).not.toContain("Q3 revenue teardown");
  });

  it("records a HostRpcError in full, with its structured attribution", async () => {
    const described = await loggedErrorFieldsForQueryFailure(
      new HostRpcError({
        code: "RPC_ERROR",
        message: "worktree.create failed: branch already checked out",
        requestId: "req-8821",
        method: "worktree.create",
        fatalDetails: null,
      }),
    );
    expect(described.message).toBe(
      "worktree.create failed: branch already checked out",
    );
    expect(described.messageLength).toBeUndefined();
    expect(described.code).toBe("RPC_ERROR");
    expect(described.method).toBe("worktree.create");
    expect(described.requestId).toBe("req-8821");
  });
});

// A service in a key segment scopes the query to that instance. The iOS shell
// crashed on launch when one (`AuthService` -> runner host -> a status-bar tap
// holding `window`) became cyclic under TanStack's structural hash.
describe("createAppQueryClient query key hashing", () => {
  class Service {
    readonly self: Service = this;
    bearer = "a";
  }

  it("hashes a cyclic service by instance, not by its fields", async () => {
    const client = createAppQueryClient();
    const service = new Service();
    await client.fetchQuery({
      queryKey: ["svc", service],
      queryFn: () => Promise.resolve(1),
    });
    service.bearer = "b";
    expect(client.getQueryData(["svc", service])).toBe(1);
    expect(client.getQueryData(["svc", new Service()])).toBeUndefined();
  });

  it("still hashes plain objects by value, key order ignored", async () => {
    const client = createAppQueryClient();
    await client.fetchQuery({
      queryKey: ["plain", { a: 1, b: 2 }],
      queryFn: () => Promise.resolve(1),
    });
    expect(client.getQueryData(["plain", { b: 2, a: 1 }])).toBe(1);
  });

  it("never lets a plain object spell an instance segment", async () => {
    const client = createAppQueryClient();
    const service = new Service();
    await client.fetchQuery({
      queryKey: ["svc", service],
      queryFn: () => Promise.resolve(1),
    });
    expect(client.getQueryData(["svc", { instance: 1 }])).toBeUndefined();
    expect(client.getQueryData(["svc", { $instance: 1 }])).toBeUndefined();
  });
});

// A lasting refusal answers the same at once, so the app's single retry would
// only make the person wait for the same answer twice.
describe("createAppQueryClient retry of a host read", () => {
  /** How many requests a read that always fails with `code` makes. */
  async function requestsFor(code: RpcErrorCode): Promise<number> {
    const client = createAppQueryClient();
    let requests = 0;
    await client
      .fetchQuery({
        queryKey: ["retry-policy", code],
        queryFn: () => {
          requests += 1;
          return Promise.reject(
            new HostRpcError({
              code,
              message: `${code} for the test`,
              requestId: "req-1",
              method: "bot.list",
              fatalDetails: null,
            }),
          );
        },
        retryDelay: 0,
      })
      .catch(() => undefined);
    return requests;
  }

  it.each(["FORBIDDEN", "UNAUTHORIZED", "E_HOST_UNSUPPORTED"] as const)(
    "asks once when the host answers %s",
    async (code) => {
      expect(await requestsFor(code)).toBe(1);
    },
  );

  it("still asks a second time when the host answers RPC_ERROR", async () => {
    expect(await requestsFor("RPC_ERROR")).toBe(2);
  });
});

describe("createAppQueryClient exact lookups", () => {
  /** Asks for the last of `size` cached rows and counts reads of the asked key. */
  async function askForLastRow(size: number) {
    const client = createAppQueryClient();
    for (let id = 0; id < size; id += 1) {
      client.setQueryData(["row", { id }], id);
    }
    let reads = 0;
    const queryKey = [
      "row",
      {
        // The cached keys are other objects, so only hashing this one counts.
        get id(): number {
          reads += 1;
          return size - 1;
        },
      },
    ];
    const found = client.getQueryCache().find({ queryKey })?.state.data;
    const findReads = reads;
    await client.invalidateQueries({ queryKey, exact: true });
    const invalidated = client
      .getQueryCache()
      .getAll()
      .filter((query) => query.state.isInvalidated)
      .map((query) => query.state.data);
    client.clear();
    return {
      found,
      invalidated,
      findReads,
      invalidateReads: reads - findReads,
    };
  }

  it("reaches one entry without hashing the asked key once per cached query", async () => {
    const few = await askForLastRow(2);
    const many = await askForLastRow(500);
    expect(many).toEqual({
      found: 499,
      invalidated: [499],
      findReads: few.findReads,
      invalidateReads: few.invalidateReads,
    });
  });

  /** One answered, one never answered and one observed, in-flight entry. */
  function seedRows(client: QueryClient): void {
    client.setQueryData(["row", { kind: "box", id: "answered" }], 1);
    client.getQueryCache().build(client, {
      queryKey: ["row", { kind: "box", id: "unanswered" }],
    });
    const observer = new QueryObserver(client, {
      queryKey: ["row", { kind: "box", id: "busy" }],
      queryFn: () => Promise.withResolvers<number>().promise,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    onTestFinished(() => {
      unsubscribe();
      client.clear();
    });
  }

  type OtherFilters = Pick<
    QueryFilters,
    "type" | "stale" | "fetchStatus" | "predicate"
  >;

  /** What `find` and an exact `findAll` answer for each asked key. */
  function lookups(client: QueryClient, filter: OtherFilters) {
    const cache = client.getQueryCache();
    return ["answered", "unanswered", "busy", "absent"].map((id) => {
      // The properties are in the other order from the cached keys.
      const queryKey = ["row", { id, kind: "box" }];
      return {
        id,
        found: cache.find({ ...filter, queryKey })?.queryHash,
        all: cache
          .findAll({ ...filter, queryKey, exact: true })
          .map((query) => query.queryHash),
      };
    });
  }

  it.each<{ name: string; filter: OtherFilters }>([
    { name: "no other filter", filter: {} },
    { name: "type active", filter: { type: "active" } },
    { name: "type inactive", filter: { type: "inactive" } },
    { name: "stale", filter: { stale: true } },
    { name: "fresh", filter: { stale: false } },
    { name: "fetching", filter: { fetchStatus: "fetching" } },
    { name: "idle", filter: { fetchStatus: "idle" } },
    {
      name: "predicate",
      filter: { predicate: (query) => query.state.data !== undefined },
    },
  ])("answers an exact key as TanStack does: $name", ({ filter }) => {
    const app = createAppQueryClient();
    const stock = new QueryClient({
      queryCache: new QueryCache(),
      defaultOptions: { queries: { queryKeyHashFn: hashAppQueryKey } },
    });
    seedRows(app);
    seedRows(stock);
    expect(lookups(app, filter)).toEqual(lookups(stock, filter));
  });

  it("still matches by prefix when the key is not exact", async () => {
    const client = createAppQueryClient();
    onTestFinished(() => client.clear());
    client.setQueryData(["other"], 0);
    client.setQueryData(["row", "a"], 1);
    client.setQueryData(["row", "b"], 2);
    const cache = client.getQueryCache();
    const first = cache.find({ queryKey: ["row"], exact: false });
    expect(first?.queryKey).toEqual(["row", "a"]);

    await client.invalidateQueries({ queryKey: ["row"] });
    expect(
      cache
        .getAll()
        .filter((query) => query.state.isInvalidated)
        .map((query) => query.queryKey),
    ).toEqual([
      ["row", "a"],
      ["row", "b"],
    ]);
  });
});

describe("createAppQueryClient query error log suppression", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function parsedLogLines(spy: {
    readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
  }): Array<{
    readonly message: string;
    readonly raw: string;
    readonly fields: Record<string, unknown>;
  }> {
    return spy.mock.calls.map((call: ReadonlyArray<unknown>) => {
      const raw = String(call[0]);
      const parsed: unknown = JSON.parse(raw.slice(raw.indexOf("{")));
      const fields =
        isRecord(parsed) && isRecord(parsed.fields) ? parsed.fields : {};
      const message =
        isRecord(parsed) && typeof parsed.message === "string"
          ? parsed.message
          : raw;
      return { message, raw, fields };
    });
  }

  it("logs the first failure in full, suppresses repeats with changing messages, and reports suppressedCount after the window or on recovery", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const client = createAppQueryClient();
      const queryKey = [
        "host",
        "authn",
        "environment.list",
        {},
        "secret-account-id-12345",
      ];
      let attempt = 0;
      let shouldFail = true;
      const runFetch = () =>
        client
          .fetchQuery({
            queryKey,
            queryFn: () => {
              attempt += 1;
              if (shouldFail) {
                return Promise.reject(
                  new HostRpcError({
                    code: "UNAUTHORIZED",
                    message: `Sign in again (attempt ${attempt})`,
                    requestId: `req-${attempt}`,
                    method: "environment.list",
                    fatalDetails: null,
                  }),
                );
              }
              return Promise.resolve("ok");
            },
            retry: false,
          })
          .catch(() => undefined);

      // 1. First failure logs immediately and in full, never leaking the hash/account id.
      await runFetch();
      const firstLines = parsedLogLines(warn).filter((l) =>
        l.raw.includes("[query] request failed"),
      );
      expect(firstLines).toHaveLength(1);
      expect(firstLines[0]?.raw).not.toContain("secret-account-id-12345");
      expect(firstLines[0]?.fields.suppressedCount).toBeUndefined();

      // 2. Five more failures within 60 s (even with changing messages) are suppressed.
      for (let i = 0; i < 5; i += 1) {
        vi.advanceTimersByTime(1_000);
        await runFetch();
      }
      expect(
        parsedLogLines(warn).filter((l) =>
          l.raw.includes("[query] request failed"),
        ),
      ).toHaveLength(1);

      // 3. Past 60 s, the next failure logs with suppressedCount: 5.
      vi.advanceTimersByTime(60_000);
      await runFetch();
      const afterWindow = parsedLogLines(warn).filter((l) =>
        l.raw.includes("[query] request failed"),
      );
      expect(afterWindow).toHaveLength(2);
      expect(afterWindow[1]?.fields.suppressedCount).toBe(5);
      expect(afterWindow[1]?.raw).not.toContain("secret-account-id-12345");

      // 4. Two more suppressed failures, then recovery reports suppressedCount: 2.
      vi.advanceTimersByTime(1_000);
      await runFetch();
      vi.advanceTimersByTime(1_000);
      await runFetch();
      shouldFail = false;
      vi.advanceTimersByTime(1_000);
      await runFetch();
      const recoveryLines = parsedLogLines(warn).filter((l) =>
        l.raw.includes("[query] request recovered"),
      );
      expect(recoveryLines).toHaveLength(1);
      expect(recoveryLines[0]?.fields.suppressedCount).toBe(2);
      expect(recoveryLines[0]?.raw).not.toContain("secret-account-id-12345");
    } finally {
      warn.mockRestore();
    }
  });

  it("logs a distinct error code immediately and leaves mutations unsuppressed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const client = createAppQueryClient();
      const queryKey = ["host", "authn", "environment.list", {}];
      let code: RpcErrorCode = "UNAUTHORIZED";
      const runFetch = () =>
        client
          .fetchQuery({
            queryKey,
            queryFn: () =>
              Promise.reject(
                new HostRpcError({
                  code,
                  message: "failed",
                  requestId: "r",
                  method: "environment.list",
                  fatalDetails: null,
                }),
              ),
            retry: false,
          })
          .catch(() => undefined);

      await runFetch();
      await runFetch();
      code = "FORBIDDEN";
      await runFetch();
      const queryWarns = parsedLogLines(warn).filter((l) =>
        l.raw.includes("[query] request failed"),
      );
      expect(queryWarns).toHaveLength(2);

      // Mutations are never suppressed.
      for (let i = 0; i < 3; i += 1) {
        const observer = new MutationObserver(client, {
          mutationKey: ["save-settings"],
          mutationFn: () =>
            Promise.reject(
              new HostRpcError({
                code: "UNAUTHORIZED",
                message: "Sign in again",
                requestId: "m",
                method: "environment.configuration.items.put",
                fatalDetails: null,
              }),
            ),
        });
        await observer.mutate().catch(() => undefined);
      }
      const mutationWarns = parsedLogLines(warn).filter((l) =>
        l.raw.includes("[mutation] request failed"),
      );
      expect(mutationWarns).toHaveLength(3);
    } finally {
      warn.mockRestore();
    }
  });

  it("bounds the suppression map so old query hashes are evicted cleanly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00.000Z"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const client = createAppQueryClient();
      const failKey = (index: number) =>
        client
          .fetchQuery({
            queryKey: ["bounded-test", index],
            queryFn: () =>
              Promise.reject(
                new HostRpcError({
                  code: "UNAUTHORIZED",
                  message: "failed",
                  requestId: "r",
                  method: "environment.list",
                  fatalDetails: null,
                }),
              ),
            retry: false,
          })
          .catch(() => undefined);

      // Fail key 0 once, then push 512 other distinct queries to evict key 0.
      await failKey(0);
      for (let i = 1; i <= 512; i += 1) {
        await failKey(i);
      }
      const before = warn.mock.calls.length;
      // Key 0 was evicted from the bounded map, so failing it again logs fresh.
      await failKey(0);
      expect(warn.mock.calls.length).toBe(before + 1);
    } finally {
      warn.mockRestore();
    }
  });
});
