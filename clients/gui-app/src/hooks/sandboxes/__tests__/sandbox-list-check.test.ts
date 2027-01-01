import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, onTestFinished, vi } from "vitest";
import type {
  SandboxListExchange,
  SandboxListTransport,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  listAnswerDigest,
  listRowTag,
  canonicalJsonStringify,
  type ListCheckAnswer,
} from "@traycer/protocol/common/list-check";
import { sandboxListResponseSchema } from "@traycer/protocol/host/sandbox-control";
import {
  BOOKING_LIST,
  EMPTY_BOOKING,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import {
  DEFAULT_IDENTITY,
  deviceSignIn,
  installFetch,
  makeService,
  okWithProfileForUser,
  setupAuthServiceLifecycleFixture,
} from "@/lib/auth/__tests__/auth-service-lifecycle.fixture";
import { sandboxDetailsProvider } from "@/lib/sandboxes/sandbox-details-provider";
import {
  beginEnvironmentCloudOperation,
  beginEnvironmentCloudAnswers,
} from "@/hooks/environment/use-environment-cloud";
import { harness } from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  followPressedWake,
  startSandboxWake,
} from "@/lib/sandboxes/sandbox-wake";
import { listingDirectory } from "@/lib/sandboxes/__tests__/sandbox-listing-fixture";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  endedSandboxHost,
  forgetEndedSandboxHost,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";
import {
  forgetListedSandboxStates,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import {
  recordSandboxWakes,
  useWokenSandboxStore,
} from "@/stores/sandboxes/woken-sandbox-store";
import {
  answeredDestroyState,
  recordAnsweredDestroyState,
} from "../record-answered-destroy-state";
import {
  recordSandboxRowAnswer,
  sandboxListQueryOptions,
  sandboxListReadAfter,
  sandboxListReadBoundary,
  sandboxListReadSentAt,
  sandboxListReadSequence,
  sandboxRowQueryOptions,
} from "../use-sandbox-list-query";
import { readCheckedSandboxList } from "../checked-sandbox-list";
import { setupFor } from "../use-sandbox-setup-held";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "./sandbox-fixtures";

setupAuthServiceLifecycleFixture();

const row = sandboxSummaryFixture({ guestConfigured: true, phase: "ready" });
const ending = sandboxSummaryFixture({
  id: "ending",
  hostId: "retiring",
  state: "destroying",
  operation: sandboxOperationFixture({}),
});
const seed = {
  sandboxes: [
    { ...row, updating: null, future: { title: "2026-12-29T00:00:00.000Z" } },
    ending,
  ],
};
const base = listAnswerDigest("sandboxes", {}, seed);
function proofFor(data: { sandboxes: readonly object[] }) {
  return canonicalJsonStringify({
    check: {
      rev: 1,
      base: listAnswerDigest("sandboxes", {}, data),
      map: data.sandboxes.map((r) => listRowTag("sandboxes", {}, r)).join(""),
    },
  });
}
const proof = proofFor(seed);
const unchanged: ListCheckAnswer<"sandboxes"> = {
  rev: 1,
  base,
  digest: base,
  kind: "unchanged",
};

function response(data: object, hint: string | null): SandboxListExchange {
  return { kind: "response", status: 200, hint, text: JSON.stringify(data) };
}

function queryClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
        staleTime: 60_000,
      },
    },
  });
  onTestFinished(() => client.clear());
  return client;
}

async function reader() {
  const { service, host } = makeService();
  let id = 0;
  const prepare = vi.fn<SandboxListTransport["prepare"]>(() =>
    Promise.resolve({
      id: ++id,
      serverBaseUrl: "https://server.test",
    }),
  );
  const send = vi.fn<SandboxListTransport["send"]>();
  const finish = vi.fn<SandboxListTransport["finish"]>(() => Promise.resolve());
  Object.assign(host, {
    sandboxListTransport: {
      prepare,
      send,
      finish,
    } satisfies SandboxListTransport,
  });
  await host.tokenStore.signIn(
    { token: "initial", refreshToken: "refresh" },
    DEFAULT_IDENTITY,
  );
  await service.start();
  vi.spyOn(host, "listSandboxes").mockResolvedValue({
    kind: "ok",
    response: sandboxListResponseSchema.parse(seed),
  });
  let rotations = 0;
  const rotate = async () => {
    rotations++;
    const rotated = Promise.withResolvers<void>();
    const stop = service
      .getRequestContextProvider()
      .onBearerRotated(() => rotated.resolve());
    try {
      await host.tokenStore.signIn(
        {
          token: rotations === 1 ? "rotated" : "rotated-again",
          refreshToken: `refresh-${rotations + 1}`,
        },
        DEFAULT_IDENTITY,
      );
      await rotated.promise;
    } finally {
      stop();
    }
  };
  const client = queryClient();
  const options = sandboxListQueryOptions(
    service,
    DEFAULT_IDENTITY.id,
    true,
    "chat-dock:timer",
  );
  const read = () => client.fetchQuery({ ...options, staleTime: 0 });
  const start = async () => {
    send.mockResolvedValueOnce(response(seed, "sandboxes/1"));
    const initial = await read();
    expect(initial).toStrictEqual(sandboxListResponseSchema.parse(seed));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toMatchObject({
      bearer: "initial",
      body: null,
      fallback: false,
    });
    if (!initial) throw new Error("Missing first observation");
    return initial;
  };
  return {
    service,
    host,
    client,
    read,
    start,
    rotate,
    options,
    prepare,
    send,
    finish,
  };
}

it("retires the authority to dispatch across same-user bearer rotation, including after proxy acquisition", async () => {
  const { service, send, rotate } = await reader();
  const read = service.beginSandboxListQuery(DEFAULT_IDENTITY.id);
  if (!read) throw new Error("Missing desktop transport");
  const { id } = await read.prepare();
  const attempt = {
    body: null,
    timeoutMs: 10000,
    read: "chat-dock:retry",
    fallback: true,
  } as const;
  await rotate();
  expect(read.current()).toBe(false);
  expect(read.send(id, attempt)).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("replays every account effect on a fresh unchanged observation and retains raw fields for the next proof", async () => {
  const { client, start, read, send, finish } = await reader();
  const initial = await start();
  const firstSequence = sandboxListReadSequence(initial);
  forgetEndedSandboxHost(ending.hostId);
  forgetListedSandboxStates();
  recordSandboxWakes([{ ...row, state: "suspended" }]);
  recordAnsweredDestroyState(
    client,
    null,
    { ...row, state: "destroying" },
    () => true,
  );
  observeSandboxSetup([offlineSandboxHost(row.hostId)], new Set());
  observeSandboxSetup([sandboxHostEntry(row.hostId, null)], new Set());
  send.mockResolvedValueOnce(response(unchanged, null));
  const next = await read();
  expect(next).not.toBe(initial);
  expect(next).toStrictEqual(sandboxListResponseSchema.parse(seed));
  expect(send.mock.calls[1][1].body).toBe(proof);
  expect(sandboxListReadSequence(initial)).toBe(firstSequence);
  expect(setupFor(row.hostId)?.stamp).toBe(sandboxListReadBoundary());
  expect(answeredDestroyState(row.hostId)).toBeNull();
  expect(endedSandboxHost(ending.hostId)?.actor).toEqual(
    ending.operation?.actor,
  );
  expect(useWokenSandboxStore.getState().byHostId[row.hostId]?.awakeAt).toEqual(
    expect.any(Number),
  );
  expect(useListedSandboxStatesStore.getState().byHostId?.[row.hostId]).toBe(
    "awake",
  );
  expect(finish.mock.calls).toEqual([
    [1, "accept"],
    [2, "accept"],
  ]);
});

it.each(["before", "after"])(
  "discards a cancelled five-second read arriving %s the replacement list removes a destroyed sandbox",
  async (arrival) => {
    const { client, options, start, read, send, finish } = await reader();
    const first = await start();
    vi.useFakeTimers();
    const held = Promise.withResolvers<SandboxListExchange>();
    const began = Promise.withResolvers<void>();
    send.mockImplementationOnce(() => {
      began.resolve();
      return held.promise;
    });
    // TanStack ignores a cancelled result. Observe the query function itself
    // so a late delivery to its caller cannot hide behind that cache fence.
    if (typeof options.queryFn !== "function")
      throw new Error("Missing reader");
    const queryFn = vi.fn(options.queryFn);
    const observer = new QueryObserver(client, {
      ...options,
      queryFn,
      refetchInterval: 5000,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    onTestFinished(unsubscribe);
    await vi.advanceTimersByTimeAsync(5000);
    await began.promise;
    expect(send.mock.calls[1][1]).toMatchObject({
      body: proof,
      read: "chat-dock:timer",
    });
    const delivery = queryFn.mock.results[0];
    if (delivery.type !== "return")
      throw new Error("Timer did not start a read");
    const completeCancelled = async () => {
      held.resolve(response(unchanged, null));
      expect(await delivery.value).toBeNull();
      expect(finish).toHaveBeenCalledWith(2, "discard");
    };
    const destroyed = {
      ...row,
      state: "destroyed" as const,
      lastTransitionAt: row.lastTransitionAt + 1,
    };
    await recordSandboxRowAnswer(
      client,
      options.queryKey,
      destroyed,
      () => true,
    );
    const mutated = client.getQueryData(options.queryKey);
    if (!mutated) throw new Error("Missing mutation answer");
    expect(mutated.sandboxes[0]).toEqual(destroyed);
    expect(sandboxListReadSequence(mutated)).toBe(
      sandboxListReadSequence(first),
    );
    if (arrival === "before") {
      await completeCancelled();
      expect(client.getQueryData(options.queryKey)).toBe(mutated);
    }
    const data = { sandboxes: [ending] };
    const patch: ListCheckAnswer<"sandboxes"> = {
      rev: 1,
      base,
      kind: "patch",
      digest: listAnswerDigest("sandboxes", {}, data),
      order: [1],
    };
    send.mockResolvedValueOnce(response(patch, null));
    const replacement = await read();
    expect(send.mock.calls[2][1].body).toBe(proof);
    expect(replacement).toStrictEqual(sandboxListResponseSchema.parse(data));
    const sequence = sandboxListReadBoundary();
    const sentAt = sandboxListReadSentAt(replacement);
    if (arrival === "after") await completeCancelled();
    expect(client.getQueryData(options.queryKey)).toBe(replacement);
    if (!replacement) throw new Error("Missing replacement");
    expect(sandboxListReadSequence(replacement)).toBe(sequence);
    expect(sandboxListReadSentAt(replacement)).toBe(sentAt);
    expect(setupFor(row.hostId)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(3);
    expect(finish).toHaveBeenCalledTimes(3);
    expect(finish).toHaveBeenCalledWith(3, "accept");

    // The cancelled check must not renew its older base behind the cache.
    send.mockResolvedValueOnce(
      response(
        {
          ...unchanged,
          base: patch.digest,
          digest: patch.digest,
        },
        null,
      ),
    );
    expect(await read()).toStrictEqual(replacement);
    expect(send.mock.calls[3][1].body).toBe(proofFor(data));
  },
);

it.each(["before", "after"])(
  "withholds an uncancelled answer arriving %s a newer read fails",
  async (arrival) => {
    const { start, read, options, send, finish } = await reader();
    await start();
    const held = Promise.withResolvers<SandboxListExchange>();
    const began = Promise.withResolvers<void>();
    send.mockImplementationOnce(() => {
      began.resolve();
      return held.promise;
    });
    const older = read();
    await began.promise;
    // A second client shares the session but does not cancel the original query.
    const later = Promise.withResolvers<SandboxListExchange>();
    const started = Promise.withResolvers<void>();
    send.mockImplementationOnce(() => {
      started.resolve();
      return later.promise;
    });
    const newer = queryClient().fetchQuery(options);
    await started.promise;
    const completeOlder = async () => {
      held.resolve(response(unchanged, null));
      expect(await older).toBeNull();
      expect(finish).toHaveBeenCalledWith(2, "discard");
    };
    if (arrival === "before") await completeOlder();
    later.resolve({ kind: "response", status: 503, text: "", hint: null });
    await expect(newer).rejects.toThrow();
    if (arrival === "after") await completeOlder();
    expect(send).toHaveBeenCalledTimes(3);
    expect(useListedSandboxStatesStore.getState().byHostId).toBeNull();
  },
);

it("uses one stamp, deadline and caller when an invalid patch needs recovery, even after the last observer leaves", async () => {
  const { start, send, finish, client, options, read } = await reader();
  await start();
  vi.useFakeTimers();
  const unsubscribe = new QueryObserver(client, {
    ...options,
    staleTime: Infinity,
  }).subscribe(() => undefined);
  const startTime = Date.now();
  const sequence = sandboxListReadBoundary();
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<SandboxListExchange>();
  send
    .mockImplementationOnce(() => {
      vi.advanceTimersByTime(1500);
      return Promise.resolve(
        response({ ...unchanged, kind: "patch", order: [1] }, null),
      );
    })
    .mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
  const pending = read();
  await started.promise;
  expect(send.mock.calls[2][1]).toMatchObject({
    body: null,
    fallback: true,
    read: "chat-dock:retry",
    timeoutMs: 8500,
  });
  unsubscribe();
  held.resolve(response(seed, "sandboxes/1"));
  const answer = await pending;
  if (!answer) throw new Error("Missing recovered answer");
  expect(sandboxListReadSentAt(answer)).toBe(startTime);
  expect(sandboxListReadSequence(answer)).toBe(sequence + 1);
  expect(finish.mock.calls).toEqual([
    [1, "accept"],
    [2, "discard"],
    [3, "accept"],
  ]);
});

it("relearns support across rollback and adopts a checked whole without a second request", async () => {
  const { start, read, send, finish } = await reader();
  await start();
  const data = { sandboxes: [{ ...ending }] };
  const whole: ListCheckAnswer<"sandboxes"> = {
    rev: 1,
    kind: "whole",
    base,
    digest: listAnswerDigest("sandboxes", {}, data),
    data,
  };
  send
    .mockResolvedValueOnce({
      kind: "response",
      status: 404,
      text: "not found",
      hint: null,
    })
    .mockResolvedValueOnce(response(seed, null))
    .mockResolvedValueOnce(response(seed, "sandboxes/1"))
    .mockResolvedValueOnce(response(whole, null));
  await read();
  await read();
  expect(await read()).toStrictEqual(sandboxListResponseSchema.parse(data));
  expect(send.mock.calls.map(([, request]) => request.body)).toEqual([
    null,
    proof,
    null,
    null,
    proof,
  ]);
  expect(finish.mock.calls).toEqual([
    [1, "accept"],
    [2, "discard"],
    [3, "accept"],
    [4, "accept"],
    [5, "accept-whole"],
  ]);
});

it.each([401, 403, 429, 503, 307])(
  "preserves the original HTTP %i failure without recovery",
  async (status) => {
    const { start, read, send, finish } = await reader();
    await start();
    send.mockResolvedValueOnce({
      kind: "response",
      status,
      text: "{}",
      hint: null,
    });
    await expect(read()).rejects.toThrow(
      status === 401 || status === 403 ? /Sign in/ : /reach Traycer/,
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenLastCalledWith(2, "discard");
  },
);

it.each(["answer", "recovery", "backoff"])(
  "keeps the last list and replaces the dock read immediately when credentials rotate during %s",
  async (phase) => {
    const { client, options, start, send, prepare, rotate, finish } =
      await reader();
    vi.useFakeTimers();
    const initial = await start();
    const observer = new QueryObserver(client, {
      ...options,
      retry: 1,
      retryDelay: 1000,
      refetchInterval: (query) =>
        query.state.data?.sandboxes.length ? 5000 : false,
    });
    onTestFinished(observer.subscribe(() => undefined));
    const invalidate = () =>
      client.invalidateQueries({
        queryKey: options.queryKey,
        refetchType: "none",
      });
    if (phase === "recovery") await invalidate();
    const previous = client.getQueryState(options.queryKey);
    if (phase === "recovery") {
      send.mockResolvedValueOnce({
        kind: "response",
        status: 200,
        text: "{",
        hint: null,
      });
      prepare
        .mockResolvedValueOnce({ id: 2, serverBaseUrl: "https://server.test" })
        .mockImplementationOnce(async () => {
          await rotate();
          return { id: 3, serverBaseUrl: "https://server.test" };
        });
    } else if (phase === "backoff") {
      send.mockResolvedValueOnce({
        kind: "response",
        status: 503,
        text: "",
        hint: null,
      });
    } else {
      send.mockImplementationOnce(async () => {
        await invalidate();
        await rotate();
        return response(unchanged, null);
      });
    }
    const next = Promise.withResolvers<SandboxListExchange>();
    send.mockReturnValueOnce(next.promise);
    await vi.advanceTimersByTimeAsync(5000);
    if (phase === "backoff") {
      expect(client.getQueryState(options.queryKey)?.fetchFailureCount).toBe(1);
      await rotate();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(options.queryKey)).toBe(initial);
    expect(client.getQueryState(options.queryKey)).toEqual({
      ...previous,
      fetchStatus: "fetching",
      isInvalidated: phase !== "backoff",
    });
    expect(finish).toHaveBeenCalledWith(2, "discard");
    if (phase === "recovery") expect(finish).toHaveBeenCalledWith(3, "discard");
    expect(send.mock.calls[2][1]).toMatchObject({
      body: null,
      bearer: "rotated",
      fallback: false,
      read: "account-refresh:retry",
    });
    const accepted = client
      .getQueryCache()
      .find({ queryKey: options.queryKey })?.promise;
    next.resolve(response(seed, "sandboxes/1"));
    await accepted;
    expect(client.getQueryState(options.queryKey)).toMatchObject({
      dataUpdatedAt: Date.now(),
      dataUpdateCount: 2,
      isInvalidated: false,
    });
  },
);

it("shares one fresh read per rotation across active observers, including two rotations in succession", async () => {
  const { client, options, start, send, rotate, finish } = await reader();
  vi.useFakeTimers();
  await start();
  const first = new QueryObserver(client, options);
  const second = new QueryObserver(client, options);
  const published = Promise.withResolvers<void>();
  onTestFinished(first.subscribe(() => undefined));
  onTestFinished(
    second.subscribe((result) => {
      if (result.data?.sandboxes.length === 1 && !result.isFetching)
        published.resolve();
    }),
  );
  const interrupted = async () => {
    await rotate();
    return response(seed, "sandboxes/1");
  };
  send
    .mockImplementationOnce(interrupted)
    .mockImplementationOnce(interrupted)
    .mockResolvedValueOnce(response({ sandboxes: [row] }, "sandboxes/1"));
  await first.refetch();
  await published.promise;
  expect(send.mock.calls.map(([, request]) => request.bearer)).toEqual([
    "initial",
    "initial",
    "rotated",
    "rotated-again",
  ]);
  expect(finish.mock.calls.map(([, result]) => result)).toEqual([
    "accept",
    "discard",
    "discard",
    "accept",
  ]);
  expect(second.getCurrentResult().data?.sandboxes).toEqual([row]);
});

it.each(["sign-out", "another account", "new sign-in"])(
  "does not replace an active list read after %s",
  async (change) => {
    const { client, service, options, start, send, rotate, finish } =
      await reader();
    await start();
    const observer = new QueryObserver(client, options);
    onTestFinished(observer.subscribe(() => undefined));
    send.mockImplementationOnce(async () => {
      await rotate();
      if (change === "new sign-in") {
        const chosen = service.chosenSignIn();
        vi.spyOn(service, "chosenSignIn").mockReturnValue({
          ...chosen,
          identityGeneration: chosen.identityGeneration + 1,
        });
        vi.spyOn(service, "signInCurrent").mockImplementation(
          (signIn) => signIn.identityGeneration !== chosen.identityGeneration,
        );
      } else {
        useAuthStore.setState({
          contextMetadata:
            change === "sign-out"
              ? null
              : { userId: "other", username: "other" },
        });
      }
      return response({ sandboxes: [] }, "sandboxes/1");
    });
    await observer.refetch();
    expect(finish).toHaveBeenLastCalledWith(2, "discard");
    expect(client.isFetching()).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
  },
);

it("discards a pending sandbox check and its retained rows across a device sign-in as another account", async () => {
  const { service, host, start, send, finish } = await reader();
  await start();
  const session = service.beginSandboxListQuery(DEFAULT_IDENTITY.id);
  if (!session) throw new Error("Missing desktop transport");
  const scope = {
    operation: "sandboxes",
    service: "https://server.test",
    authority: ["user", session.userId, session.credentialGeneration],
    query: {},
  } as const;
  expect(session.reader.snapshot(scope)).toEqual(seed);
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<SandboxListExchange>();
  send.mockImplementationOnce(() => {
    started.resolve();
    return held.promise;
  });
  // Exercise the session guard without the query observer's separate account fence.
  const pending = readCheckedSandboxList(
    session,
    "chat-dock:timer",
    session.current,
    sandboxListReadBoundary() + 1,
  );
  await started.promise;
  expect(send.mock.calls[1][1].body).toBe(proof);
  const restore = installFetch(() => okWithProfileForUser("user-2"));
  try {
    await deviceSignIn(service, host, "other-account-token");
  } finally {
    restore();
  }
  expect(service.currentAuthEra().identity).toBe("user-2");
  held.resolve(response(unchanged, null));
  await expect(pending).resolves.toBeNull();
  expect(finish.mock.calls).toEqual([
    [1, "accept"],
    [2, "discard"],
  ]);
  expect(session.rotated()).toBe(false);
  expect(session.reader.snapshot(scope)).toBeNull();
  expect(useListedSandboxStatesStore.getState().sandboxIds.size).toBe(0);
});

it.each(["load", "export"])(
  "uses the replacement observation for a Details %s",
  async (action) => {
    const { client, options, start, rotate, send } = await reader();
    vi.useFakeTimers();
    await start();
    onTestFinished(
      new QueryObserver(client, options).subscribe(() => undefined),
    );
    const load = () =>
      sandboxDetailsProvider(
        { environmentId: "env-personal", kind: "sandbox", key: row.id },
        {
          auth: null,
          environmentCloud: beginEnvironmentCloudOperation(null, () =>
            Promise.resolve(),
          ),
          environmentAnswers: beginEnvironmentCloudAnswers(null),
          queryClient: client,
        },
      );
    send.mockResolvedValue(response(seed, null));
    const entry = action === "export" ? await load() : null;
    if (!entry) vi.setSystemTime(Date.now() + 1000);
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<SandboxListExchange>();
    const before = send.mock.calls.length;
    send
      .mockImplementationOnce(async () => {
        await rotate();
        return response(seed, null);
      })
      .mockImplementationOnce(() => {
        started.resolve();
        return held.promise;
      });
    const result = entry ? entry.exportDiagnostics() : load();
    const expected = expect(result).resolves.toMatchObject({
      title: "renamed",
    });
    await started.promise;
    held.resolve(
      response({ sandboxes: [{ ...row, displayName: "renamed" }] }, null),
    );
    await expected;
    expect(send).toHaveBeenCalledTimes(before + 2);
  },
);

it("keeps the replacement alive after the last observer leaves when rotation follows validation", async () => {
  const { service, client, options, start, read, rotate, send, finish } =
    await reader();
  await start();
  const stop = new QueryObserver(client, options).subscribe(() => undefined);
  onTestFinished(stop);
  const session = service.beginSandboxListQuery(DEFAULT_IDENTITY.id);
  if (!session) throw new Error("Missing desktop transport");
  const validate = session.reader.read.bind(session.reader);
  vi.spyOn(session.reader, "read").mockImplementationOnce(async (input) => {
    const candidate = await validate(input);
    await rotate();
    return candidate;
  });
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<SandboxListExchange>();
  send
    .mockResolvedValueOnce(response(unchanged, null))
    .mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
  const pending = read();
  await started.promise;
  stop();
  held.resolve(response({ sandboxes: [] }, null));
  await expect(pending).resolves.toEqual({ sandboxes: [] });
  expect(finish.mock.calls).toEqual([
    [1, "accept"],
    [2, "discard"],
    [3, "accept"],
  ]);
});

it("keeps a shared chat lifecycle read pending through its own credential replacement", async () => {
  const { client, options, start, read, rotate, send } = await reader();
  await start();
  onTestFinished(new QueryObserver(client, options).subscribe(() => undefined));
  const boundary = sandboxListReadBoundary();
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<SandboxListExchange>();
  send
    .mockImplementationOnce(async () => {
      await rotate();
      return response(unchanged, null);
    })
    .mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
  const original = read();
  const shared = sandboxListReadAfter(client, options.queryKey, boundary);
  expect(shared).not.toBeNull();
  await started.promise;
  held.resolve(response({ sandboxes: [] }, null));
  await expect(shared).resolves.toEqual({ sandboxes: [] });
  expect(await original).toBe(await shared);
  expect(send).toHaveBeenCalledTimes(3);
});

it("uses the replacement awake poll in the final second of an Open terminal wake", async () => {
  const { client, service, options, send, rotate } = await reader();
  vi.useFakeTimers();
  const resuming = sandboxSummaryFixture({
    state: "resuming",
    capacityWaitSupported: true,
    wakeBudgetMs: 121_000,
    wakeOperationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
  });
  const awake = {
    ...resuming,
    state: "awake",
    lastTransitionAt: resuming.lastTransitionAt + 1,
  };
  vi.spyOn(service, "supportsCapacityWait").mockReturnValue(true);
  vi.spyOn(service, "listSandboxes").mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [resuming] },
  });
  const { directory } = listingDirectory(() =>
    sandboxHostEntry(resuming.hostId, null),
  );
  send.mockResolvedValue(response({ sandboxes: [resuming] }, null));
  const stop = new QueryObserver(client, options).subscribe(() => undefined);
  onTestFinished(stop);
  const wake = startSandboxWake(
    client,
    { auth: service, directory },
    resuming.hostId,
    "open-terminal",
  );
  await vi.advanceTimersByTimeAsync(118_000);
  const answer = response({ sandboxes: [awake] }, null);
  const before = send.mock.calls.length;
  send
    .mockImplementationOnce(async () => {
      await rotate();
      return answer;
    })
    .mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(answer), 100)),
    );
  await vi.advanceTimersByTimeAsync(2000);
  // The replacement is in flight. Exclude the ordinary post-wake refresh.
  stop();
  await vi.advanceTimersByTimeAsync(100);
  expect(
    send.mock.calls.slice(before).map(([, request]) => request.bearer),
  ).toEqual(["initial", "rotated"]);
  expect(client.getQueryData(options.queryKey)?.sandboxes[0].state).toBe(
    "awake",
  );
  await vi.advanceTimersByTimeAsync(900);
  expect(await wake).toMatchObject({ kind: "awake" });
});

it("marks the staged target gone when only the replacement confirms deletion after rotation", async () => {
  const { client, service, options, send, rotate } = await reader();
  const suspended = sandboxSummaryFixture({ state: "suspended" });
  send.mockResolvedValueOnce(response({ sandboxes: [suspended] }, null));
  await client.fetchQuery(options);
  onTestFinished(new QueryObserver(client, options).subscribe(() => undefined));
  const key = "landing:gone-after-rotation";
  const store = useStagedSandboxStore.getState();
  store.stage(key, {
    kind: "existing",
    configuration: { kind: "personal" },
    name: "sandbox",
    sandboxId: suspended.id,
    hostId: suspended.hostId,
    verb: "resume",
  });
  store.report(key, { sendTaken: true });
  onTestFinished(() => store.clear(key));
  onTestFinished(holdHandoffOwner(key, null, ownerGoneOnUnmount));
  const { deps, directory } = harness({}, false, Date.now());
  onTestFinished(() => directory.dispose());
  const absent = response({ sandboxes: [] }, null);
  const started = Promise.withResolvers<void>();
  const held = Promise.withResolvers<SandboxListExchange>();
  send
    .mockImplementationOnce(async () => {
      await rotate();
      return absent;
    })
    .mockImplementationOnce(() => {
      started.resolve();
      return held.promise;
    });
  const run = runStagedSandbox(
    key,
    false,
    { taskId: null, resume: false },
    {
      ...deps,
      auth: service,
      queryClient: client,
      userId: DEFAULT_IDENTITY.id,
      wake: () => Promise.resolve({ kind: "not-wakeable", state: null }),
    },
  );
  await Promise.race([started.promise, run]);
  expect(send.mock.calls[1][1].read).toBe("sandbox-destroy:reconcile");
  const accepted = client
    .getQueryCache()
    .find({ queryKey: options.queryKey })?.promise;
  held.resolve(absent);
  await Promise.all([run, accepted]);
  expect(send).toHaveBeenCalledTimes(3);
  expect(client.getQueryData(options.queryKey)?.sandboxes).toEqual([]);
  expect(readStagedSandbox(key)?.failure).toMatchObject({
    code: "wake",
    gone: true,
  });
});

it("keeps following a creating host when a retired poll reverts to a list from before the open", async () => {
  const { client, service, options, start, rotate, send, finish } =
    await reader();
  vi.useFakeTimers();
  const earlier = await start();
  const creating = sandboxSummaryFixture({
    id: "first-automation",
    hostId: "new-automation",
    state: "creating",
  });
  const awake = {
    ...creating,
    state: "awake" as const,
    lastTransitionAt: creating.lastTransitionAt + 1,
  };
  const { directory } = listingDirectory(() =>
    sandboxHostEntry(creating.hostId, null),
  );
  const wake = { mutationKey: sandboxMutationKeys.wake(creating.hostId) };
  send
    .mockImplementationOnce(async () => {
      await rotate();
      return response(unchanged, null);
    })
    .mockResolvedValueOnce(response({ sandboxes: [awake] }, "sandboxes/1"));
  followPressedWake({
    client,
    binding: { auth: service, directory },
    row: creating,
  });
  await vi.advanceTimersByTimeAsync(2000);
  expect(finish).toHaveBeenCalledWith(2, "discard");
  expect(client.getQueryData(options.queryKey)).toBe(earlier);
  expect(client.isMutating(wake)).toBe(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(send.mock.calls[2][1]).toMatchObject({
    body: null,
    bearer: "rotated",
    read: "sandbox-wake:mutation",
  });
  expect(client.getQueryData(options.queryKey)).toMatchObject({
    sandboxes: [{ hostId: creating.hostId, state: "awake" }],
  });
  expect(client.isMutating(wake)).toBe(0);
  await vi.advanceTimersByTimeAsync(300_000);
});

it("returns no single-row observation when the list fallback retires over an older cache entry", async () => {
  const { client, service, options, start, rotate, send } = await reader();
  const previous = await start();
  vi.spyOn(service, "getSandbox").mockResolvedValue({
    kind: "network-error",
    detail: "offline",
  });
  send.mockImplementationOnce(async () => {
    await rotate();
    return response(unchanged, null);
  });
  const result = await client.fetchQuery(
    sandboxRowQueryOptions(service, DEFAULT_IDENTITY.id, "new-sandbox", true),
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(result).toBeNull();
  expect(client.getQueryData(options.queryKey)).toBe(previous);
});

it("leaves a retired first read pending until the active observer receives a current list", async () => {
  const { client, options, send, rotate, finish } = await reader();
  const next = Promise.withResolvers<SandboxListExchange>();
  const started = Promise.withResolvers<void>();
  send
    .mockImplementationOnce(async () => {
      await rotate();
      return response({ sandboxes: [] }, "sandboxes/1");
    })
    .mockImplementationOnce(() => {
      started.resolve();
      return next.promise;
    });
  const observer = new QueryObserver(client, options);
  const settled = Promise.withResolvers<void>();
  onTestFinished(
    observer.subscribe((result) => {
      if (!result.isFetching) settled.resolve();
    }),
  );
  await Promise.race([settled.promise, started.promise]);
  expect(client.getQueryState(options.queryKey)).toMatchObject({
    data: undefined,
    dataUpdatedAt: 0,
    dataUpdateCount: 0,
    status: "pending",
  });
  await started.promise;
  expect(send.mock.calls[1][1]).toMatchObject({
    body: null,
    bearer: "rotated",
  });
  const accepted = client
    .getQueryCache()
    .find({ queryKey: options.queryKey })?.promise;
  next.resolve(response(seed, "sandboxes/1"));
  await accepted;
  expect(client.getQueryData(options.queryKey)).toStrictEqual(
    sandboxListResponseSchema.parse(seed),
  );
  expect(finish.mock.calls).toEqual([
    [1, "discard"],
    [2, "accept"],
  ]);
});

it("starts cold after a same-user window reload and reuses only the new window's list", async () => {
  const first = await reader();
  await first.start();
  first.client.clear();
  const reloaded = await reader();
  const data = { sandboxes: [ending] };
  const digest = listAnswerDigest("sandboxes", {}, data);
  reloaded.send
    .mockResolvedValueOnce(response(data, "sandboxes/1"))
    .mockResolvedValueOnce(
      response({ ...unchanged, base: digest, digest }, null),
    );
  await reloaded.read();
  expect(await reloaded.read()).toStrictEqual(
    sandboxListResponseSchema.parse(data),
  );
  expect(reloaded.send.mock.calls.map(([, request]) => request.body)).toEqual([
    null,
    proofFor(data),
  ]);
});

it("stops after a malformed ordinary recovery and drops the old support hint", async () => {
  const { read, start, send } = await reader();
  await start();
  send
    .mockResolvedValueOnce({
      kind: "response",
      status: 400,
      hint: null,
      text: JSON.stringify({ code: "LIST_CHECK_UNSUPPORTED", statusCode: 400 }),
    })
    .mockResolvedValueOnce({
      kind: "response",
      status: 200,
      hint: "sandboxes/1",
      text: "{",
    });
  await expect(read()).rejects.toThrow(/reach Traycer/);
  expect(send).toHaveBeenCalledTimes(3);
  send.mockResolvedValueOnce(response(seed, null));
  await read();
  expect(send.mock.calls[3][1]).toMatchObject({ body: null, fallback: false });
});

it("does not spend a second HTTP budget on a late recovery proxy", async () => {
  const { read, start, send, prepare, finish } = await reader();
  await start();
  vi.useFakeTimers();
  const began = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const late = Promise.withResolvers<{ id: number; serverBaseUrl: string }>();
  finish.mockImplementation((id, outcome) => {
    if (id === 3 && outcome === "discard") released.resolve();
    return Promise.resolve();
  });
  prepare
    .mockImplementationOnce(() =>
      Promise.resolve({ id: 2, serverBaseUrl: "https://server.test" }),
    )
    .mockImplementationOnce(() => {
      began.resolve();
      return late.promise;
    });
  send.mockImplementationOnce(() => {
    vi.advanceTimersByTime(9500);
    return Promise.resolve({
      kind: "response",
      status: 405,
      text: "",
      hint: null,
    });
  });
  const failed = expect(read()).rejects.toThrow(/reach Traycer/);
  await began.promise;
  await vi.advanceTimersByTimeAsync(500);
  await failed;
  late.resolve({ id: 3, serverBaseUrl: "https://server.test" });
  await released.promise;
  expect(send).toHaveBeenCalledTimes(2);
});

it("measures adopted activity-only replacements against raw rows by id, including UTF-8 and index costs", async () => {
  const { read, send, finish } = await reader();
  const rows = Array.from({ length: 11 }, (_, i) => ({
    ...row,
    id: String(i),
    hostId: "host-" + i,
    displayName: "試験 🧭",
    lastActivityAt: 100,
    future: { first: true, nested: { lastActivityAt: 1 } },
  }));
  const previous = { sandboxes: rows };
  send.mockResolvedValueOnce(response(previous, "sandboxes/1"));
  await read();
  const activity = {
    ...rows[10],
    lastActivityAt: null,
    future: { nested: { lastActivityAt: 1 }, first: true },
  };
  const guest = { ...rows[2], lastActivityAt: 101, guestConfigured: false };
  const disk = { ...rows[3], lastActivityAt: 101, lowDiskFreeMb: 25 };
  const extra = {
    ...rows[4],
    lastActivityAt: 101,
    future: { first: true, nested: { lastActivityAt: 2 } },
  };
  const added = { ...activity, id: "new", hostId: "new-host" };
  const data = { sandboxes: [activity, rows[1], guest, disk, extra, added] };
  const patch: ListCheckAnswer<"sandboxes"> = {
    rev: 1,
    kind: "patch",
    order: [activity, 1, guest, disk, extra, added],
    base: listAnswerDigest("sandboxes", {}, previous),
    digest: listAnswerDigest("sandboxes", {}, data),
  };
  send.mockResolvedValueOnce(response(patch, null));
  expect(await read()).toStrictEqual(sandboxListResponseSchema.parse(data));
  const bytes = new TextEncoder().encode(JSON.stringify(activity)).length;
  expect(finish).toHaveBeenLastCalledWith(2, "accept", {
    changedRows: 5,
    activityOnlyRows: 1,
    activityOnlyBytes: bytes,
    avoidableBytes: bytes - 2,
  });
});

it("counts the order array saved when the reduced list would be unchanged, and never reports an invalid patch", async () => {
  const { start, read, send, finish } = await reader();
  await start();
  const active = { ...seed.sandboxes[0], lastActivityAt: 123 };
  const data = { sandboxes: [active, ending] };
  const digest = listAnswerDigest("sandboxes", {}, data);
  const patch = { kind: "patch", rev: 1, base, digest, order: [active, 1] };
  send
    .mockResolvedValueOnce(response({ ...patch, digest: base }, null))
    .mockResolvedValueOnce(response(seed, "sandboxes/1"));
  await read();
  expect(finish.mock.calls.slice(1)).toEqual([
    [2, "discard"],
    [3, "accept"],
  ]);
  send.mockResolvedValueOnce(response(patch, null));
  await read();
  const bytes = (value: object) =>
    new TextEncoder().encode(JSON.stringify(value)).length;
  expect(finish).toHaveBeenLastCalledWith(4, "accept", {
    changedRows: 1,
    activityOnlyRows: 1,
    activityOnlyBytes: bytes(active),
    avoidableBytes: bytes(patch) - bytes(unchanged),
  });
});

it.each(["references move", "replacements move", "a row disappears"] as const)(
  "keeps the cost of ordering when only activity changes and %s",
  async (change) => {
    const { read, send, finish } = await reader();
    const rows = ["a", "b", "c"].map((id) => ({
      ...row,
      id,
      hostId: "host-" + id,
      lastActivityAt: 100,
    }));
    const previous = { sandboxes: rows };
    send.mockResolvedValueOnce(response(previous, "sandboxes/1"));
    await read();
    const a = { ...rows[0], lastActivityAt: 101 };
    const b = { ...rows[1], lastActivityAt: 101 };
    const order = {
      "references move": [a, 2, 1],
      "replacements move": [b, a, 2],
      "a row disappears": [a, 1],
    }[change];
    const data = {
      sandboxes: order.map((slot) =>
        typeof slot === "number" ? rows[slot] : slot,
      ),
    };
    const patch = {
      kind: "patch",
      rev: 1,
      base: listAnswerDigest("sandboxes", {}, previous),
      digest: listAnswerDigest("sandboxes", {}, data),
      order,
    };
    send.mockResolvedValueOnce(response(patch, null));
    await read();
    const changed = order.filter((slot) => typeof slot !== "number");
    const bytes = changed.reduce(
      (total, item) =>
        total + new TextEncoder().encode(JSON.stringify(item)).length,
      0,
    );
    expect(finish).toHaveBeenLastCalledWith(2, "accept", {
      changedRows: changed.length,
      activityOnlyRows: changed.length,
      activityOnlyBytes: bytes,
      avoidableBytes: bytes - changed.length,
    });
  },
);

it("keeps the listed bookings when a row answer replaces a sandbox", async () => {
  const { client, options, read, send } = await reader();
  send.mockResolvedValueOnce(response(BOOKING_LIST, null));
  const listed = await read();
  if (!listed) throw new Error("Missing listing");
  expect(listed.bookings).toEqual([EMPTY_BOOKING]);
  const answered = {
    ...listed.sandboxes[0],
    displayName: "renamed-by-answer",
    lastTransitionAt: listed.sandboxes[0].lastTransitionAt + 1,
  };

  await recordSandboxRowAnswer(client, options.queryKey, answered, () => true);

  const recorded = client.getQueryData(options.queryKey);
  expect(recorded?.sandboxes).toEqual([answered]);
  expect(recorded?.bookings).toEqual([EMPTY_BOOKING]);
});
