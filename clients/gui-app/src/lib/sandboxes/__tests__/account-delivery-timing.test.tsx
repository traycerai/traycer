import { accountFetch } from "../account-fetch";
import {
  watchAccountQuery,
  beginComputerAccount,
  computerAccountView,
} from "../account-delivery-timing";
import { accountEvidence } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi, onTestFinished } from "vitest";
import { z } from "zod";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { accountRequestWritten } from "@traycer/protocol/host-transport/remote/delivery-marks";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useFirstMessageDefaultProfileId } from "@/hooks/providers/use-first-message-default-profile-id";
import { appLogger, setAppLogLevel } from "@/lib/logger";
import {
  accountChangeReceived,
  beginArrival,
  endArrival,
} from "../sandbox-delivery-timing";
import { providerRow } from "./pending-send-fixtures";

const hostId = mockLocalHostEntry.hostId;
const profileId = "private-login";
const pending = "pending";
const profile = pinProfile({
  profileId,
  kind: "managed",
  label: "private@example.test",
  enabled: true,
  authStatus: "unknown",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});
const list: ProvidersListResponse = {
  native: null,
  providers: [
    {
      ...providerRow("codex", null),
      authPending: true,
      profiles: [{ ...profile, presence: { kind: "no-home" } }],
    },
  ],
};
const pages = z.array(
  z.array(z.looseObject({ name: z.string(), sequence: z.number().optional() })),
);

function capture(active: boolean, scope: "full" | "scoped") {
  vi.useFakeTimers();
  const debug = vi.spyOn(appLogger, "debug");
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = Promise.withResolvers<ProvidersListResponse>();
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "wire-1",
    handlers: { "providers.list": () => result.promise },
  });
  const request = vi.spyOn(messenger, "request");
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: createHostQueryInvalidator(queries),
    findHostById: (id) => (id === hostId ? mockLocalHostEntry : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "private-token",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  if (scope === "scoped")
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 24 },
    });
  if (active) beginArrival(pending, "create", "sandbox", hostId);
  const hook = renderHook(
    ({ ready }) => {
      const full = useProvidersListForClient(client, {
        enabled: scope === "full",
        subscribed: scope === "full",
      });
      return useFirstMessageDefaultProfileId({
        client,
        hostId,
        requestId: pending,
        harnessId: "codex",
        profileId,
        accountFollowsDefault: true,
        active: ready,
        providers: full.data,
        providerUpdatedAt: full.dataUpdatedAt,
        harnesses: undefined,
        catalogUpdatedAt: 0,
        pendingSandbox: {
          opening: null,
          hintBuilt: () => {},
          fullEntryHash: full.entryHash,
          fullActive: scope === "full",
        },
      });
    },
    {
      initialProps: { ready: false },
      wrapper: ({ children }) => (
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      ),
    },
  );
  onTestFinished(() => {
    hook.unmount();
    endArrival(pending, "interrupted");
    spine.dispose();
    queries.clear();
    resetNegotiatedManifests();
    vi.useRealTimers();
    debug.mockRestore();
  });
  return async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2);
    });
    expect(request).toHaveBeenCalledTimes(1);
    const [, params, options] = request.mock.calls[0];
    expect(params).toMatchObject(
      scope === "scoped" ? { onlyProvider: "codex" } : { native: null },
    );
    accountRequestWritten(options.authority.abortSignal, "wire-1");
    accountChangeReceived("other", false);
    accountChangeReceived(hostId, false);
    await act(async () => {
      result.resolve(list);
      await vi.advanceTimersByTimeAsync(8);
    });
    hook.rerender({ ready: true });
    hook.rerender({ ready: true });
    expect(hook.result.current.decision).toBe("waiting");
    endArrival(pending, "interrupted");
    const traces = debug.mock.calls.filter(
      ([tag]) => tag === "[sandbox-delivery-trace]",
    );
    expect(traces).toHaveLength(active ? 1 : 0);
    if (!active) return [];
    expect(JSON.stringify(traces)).not.toContain("private");
    return pages.parse(traces[0][1].pages).flat();
  };
}

it.each(["scoped", "full"] as const)(
  "links one %s read before handoff to the committed folder wait",
  async (scope) => {
    const marks = await capture(true, scope)();
    expect(marks.map((mark) => mark.name)).toEqual([
      "accountQueryStart",
      "accountChangeReceived",
      "accountQueryEnd",
      "accountDecision",
    ]);
    const [start, change, end, decision] = marks;
    expect(start.sequence).toBeTypeOf("number");
    expect(end.durationMs).toBeTypeOf("number");
    expect(start).toMatchObject({
      scope,
      trigger: "initial",
      source: "read",
    });
    expect(change).toMatchObject({ catchUp: false });
    expect(end).toMatchObject({
      scope,
      sequence: start.sequence,
      requestId: "wire-1",
      joined: false,
      outcome: "success",
      presence: "no-home",
      auth: "unknown",
    });
    expect(decision).toMatchObject({
      scope,
      sequence: start.sequence,
      choice: "named",
      reason: "no-home",
      catalogVeto: false,
      result: "waiting",
    });
  },
);

it("leaves all four marks off outside an arrival", async () => {
  expect(await capture(false, "scoped")()).toEqual([]);
});

it("keeps every account mark out of the renderer log above debug level", async () => {
  const output = vi.spyOn(console, "warn");
  setAppLogLevel("info");
  onTestFinished(() => {
    setAppLogLevel("debug");
    output.mockRestore();
  });
  expect(await capture(true, "full")()).toHaveLength(4);
  expect(JSON.stringify(output.mock.calls)).not.toContain(
    "[sandbox-delivery-trace]",
  );
});

it("separates a cache hit from a shared poll and an invalidated read", async () => {
  const cacheClient = new QueryClient();
  const cache = cacheClient.getQueryCache();
  const debug = vi.spyOn(appLogger, "debug");
  const key = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
  const hash = cacheClient.defaultQueryOptions({ queryKey: key }).queryHash;
  cacheClient.setQueryData(key, list);
  const stops: Array<() => void> = [];
  function attach(id: string) {
    beginArrival(id, "create", "sandbox", hostId);
    const stop = watchAccountQuery(cache, id, { scope: "full", hash }, (data) =>
      accountEvidence(
        { hostId, harnessId: "codex", profileId },
        data,
        false,
        undefined,
      ),
    );
    if (stop) stops.push(stop);
  }
  onTestFinished(() => {
    for (const stop of stops) stop();
    for (const id of ["first", "second"]) endArrival(id, "interrupted");
    cacheClient.clear();
    debug.mockRestore();
  });
  attach("first");
  const read = Promise.withResolvers<ProvidersListResponse>();
  const nextRead = () => read.promise;
  const poll = cacheClient.fetchQuery(
    queryOptions({
      queryKey: key,
      queryFn: ({ signal, queryKey }) => {
        accountFetch(queryKey, signal);
        accountRequestWritten(signal, "shared");
        return nextRead();
      },
    }),
  );
  attach("second");
  read.resolve(list);
  await poll;
  await cacheClient.invalidateQueries({ queryKey: key });
  await cacheClient.fetchQuery(
    queryOptions({
      queryKey: key,
      queryFn: ({ signal, queryKey }) => {
        accountFetch(queryKey, signal);
        accountRequestWritten(signal, "changed");
        return list;
      },
    }),
  );
  for (const id of ["first", "second"]) endArrival(id, "interrupted");
  const traces = debug.mock.calls
    .filter(([tag]) => tag === "[sandbox-delivery-trace]")
    .map(([, fields]) => pages.parse(fields.pages).flat());
  expect(traces).toHaveLength(2);
  for (const [index, marks] of traces.entries()) {
    expect(marks).toMatchObject([
      { name: "accountQueryStart", source: "cache" },
      { name: "accountQueryEnd", requestId: null },
      { name: "accountQueryStart", source: index === 0 ? "read" : "join" },
      { name: "accountQueryEnd", requestId: "shared", joined: index === 1 },
      { name: "accountQueryStart", trigger: "changed" },
      { name: "accountQueryEnd", requestId: "changed" },
    ]);
  }
});

it("keeps a failed attempt distinct from a retry on the same query", async () => {
  vi.useFakeTimers();
  const queries = new QueryClient();
  const cache = queries.getQueryCache();
  const key = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
  const query = cache.build(queries, { queryKey: key });
  const debug = vi.spyOn(appLogger, "debug");
  beginArrival(pending, "wake", "sandbox", hostId);
  const stop = watchAccountQuery(
    cache,
    pending,
    { scope: "full", hash: query.queryHash },
    (data) =>
      accountEvidence(
        { hostId, harnessId: "codex", profileId },
        data,
        false,
        undefined,
      ),
  );
  onTestFinished(() => {
    stop?.();
    endArrival(pending, "interrupted");
    queries.clear();
    debug.mockRestore();
    vi.useRealTimers();
  });
  let count = 0;
  const firstTry = () => ++count === 1;
  const retry = queries.fetchQuery(
    queryOptions({
      queryKey: key,
      retry: 1,
      retryDelay: 5,
      queryFn: ({ signal, queryKey }) => {
        accountFetch(queryKey, signal);
        if (firstTry()) throw new Error("private failure");
        accountRequestWritten(signal, "retry");
        return list;
      },
    }),
  );
  await vi.advanceTimersByTimeAsync(10);
  await retry;
  endArrival(pending, "interrupted");
  const [line] = debug.mock.calls.filter(
    ([tag]) => tag === "[sandbox-delivery-trace]",
  );
  expect(JSON.stringify(line)).not.toContain("private");
  const marks = pages.parse(line[1].pages).flat();
  expect(marks).toMatchObject([
    { name: "accountQueryStart", trigger: "initial" },
    { name: "accountQueryEnd", outcome: "error", requestId: null },
    { name: "accountQueryStart", trigger: "retry" },
    { name: "accountQueryEnd", outcome: "success", requestId: "retry" },
  ]);
  expect(marks[0].sequence).not.toBe(marks[2].sequence);
});

it("records a ready computer's cached login at first Send without a new read or identity fields", () => {
  const client = new QueryClient();
  const debug = vi.spyOn(appLogger, "debug");
  onTestFinished(() => {
    client.clear();
    debug.mockRestore();
  });
  const key = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    hostId,
    "providers.list",
    { native: null },
  );
  const hash = client.defaultQueryOptions({ queryKey: key }).queryHash;
  const row = providerRow("codex", null);
  const ready: ProvidersListResponse = {
    native: null,
    providers: [{ ...row, auth: { ...row.auth, status: "authenticated" } }],
  };
  client.setQueryData(key, ready);
  const toolbar = {};
  const describe = (data: ProvidersListResponse) =>
    accountEvidence(
      { hostId, harnessId: "codex", profileId: null },
      data,
      false,
      undefined,
    );
  computerAccountView(toolbar, {
    hostId,
    cache: client.getQueryCache(),
    hash,
    list: ready,
    describe,
    evidence: () => describe(ready),
    result: "ready",
    bypass: null,
  });
  expect(
    debug.mock.calls.filter(([tag]) => tag === "[sandbox-delivery-trace]"),
  ).toHaveLength(0);
  beginComputerAccount(toolbar, false);
  const lines = debug.mock.calls.filter(
    ([tag]) => tag === "[sandbox-delivery-trace]",
  );
  expect(lines).toHaveLength(1);
  const trace = lines[0][1];
  expect(trace.kind).toBe("computer");
  for (const field of ["pendingId", "hostId", "sandboxId", "windowKey"])
    expect(trace).not.toHaveProperty(field);
  expect(pages.parse(trace.pages).flat()).toMatchObject([
    { name: "accountQueryStart", scope: "full", source: "cache" },
    {
      name: "accountQueryEnd",
      cached: true,
      requestId: null,
      auth: "authenticated",
    },
    {
      name: "accountDecision",
      result: "cache-hit",
      choice: "ambient",
      cached: true,
    },
  ]);
  expect(client.isFetching()).toBe(0);
});
