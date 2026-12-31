import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  endedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";
import {
  answeredDestroyState,
  recordAnsweredDestroyState,
} from "../record-answered-destroy-state";
import {
  sandboxListQueryOptions,
  sandboxListReadSentAt,
  sandboxRowQueryOptions,
  selectNewestSandboxRowAnswer,
  type SandboxRowReadAuth,
} from "../use-sandbox-list-query";
import {
  admitted,
  resetSandboxSetupOwner,
  setupFor,
  useSetupAfter,
} from "../use-sandbox-setup-held";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "./sandbox-fixtures";

const USER = "user-1";
const BOX = "sbx_a";
const HOST = "host-a";

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id: BOX,
    hostId: HOST,
    state: "awake",
    guestConfigured: true,
    phase: "ready",
    ...overrides,
  });
}

const ok = (sandbox: SandboxSummary): SandboxFetchResult => ({
  kind: "ok",
  sandbox,
});
const listOf = (
  sandboxes: readonly SandboxSummary[],
): SandboxListFetchResult => ({
  kind: "ok",
  response: { sandboxes: [...sandboxes] },
});
const notFound: SandboxFetchResult = {
  kind: "refused",
  status: 404,
  code: "sandbox_not_found",
  reason: null,
  shortfallMc: null,
  newRateMcPerHour: null,
  currentAwakeBurnMcPerHour: null,
  message: null,
};

function fakeAuth() {
  return {
    getSandbox: vi.fn<(sandboxId: string) => Promise<SandboxFetchResult>>(),
    listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
  };
}

const clients: QueryClient[] = [];

function newClient(retry: number): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry,
        retryDelay: 0,
        gcTime: Infinity,
      },
    },
  });
  clients.push(client);
  return client;
}

function readRow(client: QueryClient, auth: SandboxRowReadAuth) {
  return client.fetchQuery({
    ...sandboxRowQueryOptions(auth, USER, BOX, true),
    staleTime: 0,
  });
}

function readList(client: QueryClient, auth: SandboxRowReadAuth) {
  return client.fetchQuery({
    ...sandboxListQueryOptions(auth, USER, true),
    staleTime: 0,
  });
}

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: userId + "@example.test" },
      { userId, username: userId },
      [],
    );
}

beforeEach(() => {
  signIn(USER);
});

afterEach(() => {
  while (clients.length > 0) clients.pop()?.clear();
  useAuthStore.getState().setSignedOut();
  resetSandboxSetupOwner();
  useEndedSandboxHostsStore.setState({ byHostId: {} });
  useWokenSandboxStore.setState({ byHostId: {} });
  useListedSandboxStatesStore.setState(
    useListedSandboxStatesStore.getInitialState(),
    true,
  );
});

describe("a one-row read's admission", () => {
  it("records its own host and leaves another host's entry untouched", async () => {
    const auth = fakeAuth();
    const other = row({ id: "sbx_b", hostId: "host-b" });
    auth.listSandboxes.mockResolvedValueOnce(listOf([other]));
    // The catch-up the row read starts stays out: only the row read speaks.
    auth.listSandboxes.mockReturnValue(
      Promise.withResolvers<SandboxListFetchResult>().promise,
    );
    auth.getSandbox.mockResolvedValue(ok(row({})));
    const client = newClient(0);
    await readList(client, auth);
    const before = setupFor("host-b");
    expect(before).toBeDefined();

    await readRow(client, auth);

    expect(admitted(row({}))).toBe(true);
    expect(setupFor("host-b")).toBe(before);
  });

  it.each([
    ["omits the host", []],
    ["lists it starting", [row({ state: "starting", guestConfigured: null })]],
    ["has no guest report yet", [row({ guestConfigured: null })]],
  ])(
    "keeps a newer row when the older list that %s lands afterwards",
    async (_name, olderRows) => {
      const auth = fakeAuth();
      const list = Promise.withResolvers<SandboxListFetchResult>();
      auth.listSandboxes.mockReturnValue(list.promise);
      auth.getSandbox.mockResolvedValue(ok(row({})));
      const client = newClient(0);

      const listRead = readList(client, auth);
      const answer = await readRow(client, auth);
      list.resolve(listOf(olderRows));
      const listData = await listRead;

      expect(answer?.sequence).toEqual(expect.any(Number));
      expect(admitted(row({}))).toBe(true);
      expect(setupFor(HOST)?.stamp).toBe(answer?.sequence);
      expect(
        selectNewestSandboxRowAnswer(
          BOX,
          answer,
          listData,
          sandboxListReadSentAt,
        ),
      ).toEqual(answer);
    },
  );

  it.each([
    ["reports the guest unconfigured", [row({ guestConfigured: false })]],
    ["omits the host", []],
  ])(
    "keeps a newer list that %s when the older row lands afterwards",
    async (_name, newerRows) => {
      const auth = fakeAuth();
      const single = Promise.withResolvers<SandboxFetchResult>();
      auth.getSandbox.mockReturnValue(single.promise);
      auth.listSandboxes.mockResolvedValue(listOf(newerRows));
      const client = newClient(0);

      const rowRead = readRow(client, auth);
      const listData = await readList(client, auth);
      const afterList = setupFor(HOST);
      single.resolve(ok(row({})));
      const answer = await rowRead;

      expect(setupFor(HOST)).toBe(afterList);
      expect(admitted(row({}))).toBe(false);
      const selected = selectNewestSandboxRowAnswer(
        BOX,
        answer,
        listData,
        sandboxListReadSentAt,
      );
      expect(selected?.kind).toBe("list");
      expect(selected?.sequence).toBeGreaterThan(answer?.sequence ?? Infinity);
      expect(selected?.row ?? null).toEqual(newerRows[0] ?? null);
    },
  );
});

describe("gone stays with the list", () => {
  it("seeds the end and the ended host from a destroyed row", async () => {
    const auth = fakeAuth();
    const operation = sandboxOperationFixture({ state: "destroyed" });
    auth.getSandbox.mockResolvedValue(
      ok(row({ state: "destroyed", operation })),
    );
    const client = newClient(0);

    const answer = await readRow(client, auth);

    expect(answer?.row?.state).toBe("destroyed");
    expect(
      client.getQueryData(sandboxQueryKeys.end(auth, USER, BOX)),
    ).toMatchObject({ cause: "verb", actor: operation.actor });
    expect(endedSandboxHost(HOST)).toMatchObject({ actor: operation.actor });
    expect(auth.listSandboxes).not.toHaveBeenCalled();
  });

  it("asks the list on a 404 and writes no end of its own", async () => {
    const auth = fakeAuth();
    auth.getSandbox.mockResolvedValue(notFound);
    auth.listSandboxes.mockResolvedValue(listOf([row({})]));
    const client = newClient(0);

    const answer = await readRow(client, auth);

    expect(answer).toMatchObject({ kind: "list", row: { state: "awake" } });
    expect(
      client.getQueryData(sandboxQueryKeys.end(auth, USER, BOX)),
    ).toBeUndefined();
    expect(endedSandboxHost(HOST)).toBeNull();
  });
});

describe("an answered destroy", () => {
  it("is released by a later one-row read that shows the host outside it", async () => {
    const auth = fakeAuth();
    auth.getSandbox.mockResolvedValue(ok(row({})));
    const client = newClient(0);
    recordAnsweredDestroyState(
      client,
      null,
      row({ state: "destroying" }),
      () => true,
    );
    expect(answeredDestroyState(HOST)).toBe("destroying");

    await readRow(client, auth);

    expect(answeredDestroyState(HOST)).toBeNull();
  });
});

describe("a one-row read that outlives its account", () => {
  const leave = {
    "a sign-out": () => useAuthStore.getState().setSignedOut(),
    "a switch away and back": () => {
      signIn("user-2");
      signIn(USER);
    },
  };
  const destroyed = ok(
    row({
      state: "destroyed",
      operation: sandboxOperationFixture({ state: "destroyed" }),
    }),
  );

  it.each([
    ["a sign-out", "the row", destroyed],
    ["a sign-out", "a 404", notFound],
    ["a switch away and back", "the row", destroyed],
    ["a switch away and back", "a 404", notFound],
  ] as const)("is dropped after %s, answering %s", async (how, _what, late) => {
    const auth = fakeAuth();
    const single = Promise.withResolvers<SandboxFetchResult>();
    auth.getSandbox.mockReturnValue(single.promise);
    auth.listSandboxes.mockResolvedValue(listOf([row({})]));
    const client = newClient(0);
    const read = readRow(client, auth);

    leave[how]();
    const setups = useSetupAfter.getState();
    const woken = useWokenSandboxStore.getState();
    const listed = useListedSandboxStatesStore.getState();
    single.resolve(late);

    expect(await read).toBeNull();
    expect(useSetupAfter.getState()).toBe(setups);
    expect(useWokenSandboxStore.getState()).toBe(woken);
    expect(useListedSandboxStatesStore.getState()).toBe(listed);
    expect(endedSandboxHost(HOST)).toBeNull();
    expect(auth.listSandboxes).not.toHaveBeenCalled();
  });
});

describe("the list catch-up behind one-row reads", () => {
  it("has one list read out per sandbox, waits for none of it, and updates the cache", async () => {
    const auth = fakeAuth();
    auth.listSandboxes.mockResolvedValueOnce(
      listOf([row({ state: "creating" })]),
    );
    const client = newClient(0);
    await readList(client, auth);
    const list = Promise.withResolvers<SandboxListFetchResult>();
    auth.listSandboxes.mockReturnValue(list.promise);

    for (const state of ["starting", "resuming", "awake"] as const) {
      auth.getSandbox.mockResolvedValueOnce(ok(row({ state })));
      expect((await readRow(client, auth))?.row?.state).toBe(state);
    }
    expect(auth.listSandboxes).toHaveBeenCalledTimes(2);

    list.resolve(listOf([row({})]));
    await vi.waitFor(() => {
      expect(
        client.getQueryData(sandboxListQueryOptions(auth, USER, true).queryKey),
      ).toEqual({ sandboxes: [row({})] });
    });
    expect(auth.listSandboxes).toHaveBeenCalledTimes(2);
  });

  it("caps chained catch-ups so state changes during the follow-up pass do not chain a third list read", async () => {
    const auth = fakeAuth();
    auth.listSandboxes.mockResolvedValueOnce(
      listOf([row({ state: "creating" })]),
    );
    const client = newClient(0);
    await readList(client, auth);
    const first = Promise.withResolvers<SandboxListFetchResult>();
    const second = Promise.withResolvers<SandboxListFetchResult>();
    auth.listSandboxes
      .mockReturnValueOnce(first.promise)
      .mockReturnValue(second.promise);

    auth.getSandbox.mockResolvedValueOnce(ok(row({ state: "starting" })));
    await readRow(client, auth);
    expect(auth.listSandboxes).toHaveBeenCalledTimes(2);

    auth.getSandbox.mockResolvedValueOnce(ok(row({ state: "resuming" })));
    await readRow(client, auth);
    first.resolve(listOf([row({ state: "starting" })]));
    await vi.waitFor(() => expect(auth.listSandboxes).toHaveBeenCalledTimes(3));

    auth.getSandbox.mockResolvedValueOnce(ok(row({ state: "awake" })));
    await readRow(client, auth);
    second.resolve(listOf([row({ state: "resuming" })]));
    const listKey = sandboxListQueryOptions(auth, USER, true).queryKey;
    await new Promise<void>((resolve) => {
      const stop = client.getQueryCache().subscribe(() => {
        const query = client
          .getQueryCache()
          .find({ queryKey: listKey, exact: true });
        if (query?.state.fetchStatus === "idle") {
          stop();
          resolve();
        }
      });
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(auth.listSandboxes).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(listKey)).toEqual({
      sandboxes: [row({ state: "resuming" })],
    });
  });
});

describe("a round where both reads fail", () => {
  it("makes one call of each, on a client that retries by default", async () => {
    const auth = fakeAuth();
    const failure: SandboxFetchResult = {
      kind: "network-error",
      detail: "offline",
    };
    auth.getSandbox.mockResolvedValue(failure);
    auth.listSandboxes.mockResolvedValue(failure);

    await expect(readRow(newClient(3), auth)).rejects.toThrow();

    expect(auth.getSandbox).toHaveBeenCalledTimes(1);
    expect(auth.listSandboxes).toHaveBeenCalledTimes(1);
  });
});
