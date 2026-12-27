import { QueryClient } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
  SandboxFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { sandboxRowQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSetupAfter } from "@/hooks/sandboxes/use-sandbox-setup-held";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { sandboxOperationFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import {
  created,
  DIALABLE,
  harness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  SANDBOX_ID,
  type RunHarness,
  type Script,
} from "./staged-sandbox-run-harness";

const START = 1_000_000;
let surfaceCount = 0;
let surfaceKey = "";
const built: RunHarness[] = [];

function start(overrides: Partial<Script>): RunHarness {
  const base = harness(overrides, true, START);
  // Keys hold the auth object: hashed as the app hashes them, two reads of one
  // row are one query.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  const next = { ...base, deps: { ...base.deps, queryClient } };
  built.push(next);
  return next;
}

/** The control plane's one-row route, answering in order; the last repeats. */
function answerRows(
  run: RunHarness,
  answers: readonly Partial<SandboxSummary>[],
) {
  let reads = 0;
  return vi.spyOn(run.auth, "getSandbox").mockImplementation(() => {
    const answer = answers[Math.min(reads, answers.length - 1)];
    reads += 1;
    return Promise.resolve({ kind: "ok", sandbox: row(answer) });
  });
}

const READY = {
  state: "awake",
  guestConfigured: true,
  phase: "ready",
} as const;

function send(
  key: string,
  target: StagedSandboxTarget,
  run: RunHarness,
  fresh: boolean,
): Promise<void> {
  const stage = readStagedSandbox(key);
  if (stage === null) useStagedSandboxStore.getState().stage(key, target);
  if (readStagedSandbox(key)?.sendTaken !== true) {
    useStagedSandboxStore.getState().report(key, { sendTaken: true });
    onTestFinished(holdHandoffOwner(key, null, ownerGoneOnUnmount));
  }
  return runStagedSandbox(
    key,
    fresh,
    { taskId: null, resume: false },
    run.deps,
  );
}

const stageOf = (key: string) => readStagedSandbox(key);

beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = composerSurfaceKey(`one-row-${surfaceCount}`);
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  useSetupAfter.setState(new Map(), true);
  while (built.length > 0) built.pop()?.directory.dispose();
});

describe("a start's wait reads only its own row", () => {
  it("settles from creating to handoff with no list read", async () => {
    const run = start({});
    const single = answerRows(run, [{ state: "creating" }, READY]);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
    expect(single.mock.calls).toEqual([[SANDBOX_ID], [SANDBOX_ID]]);
    expect(run.auth.listReads).toBe(0);
  });

  const reachable = { state: "creating", phase: "proxy-reachable" } as const;
  const throttled: SandboxFetchResult = {
    kind: "refused",
    status: 429,
    code: "rate_limited",
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };

  it("bounds the remaining pause if the wall clock goes back between probes", async () => {
    const run = start({});
    answerRows(run, [reachable, reachable, reachable, READY]);
    const sleep = run.deps.sleep;
    const pauses: number[] = [];
    vi.spyOn(run.deps, "sleep").mockImplementation((ms) => {
      pauses.push(ms);
      if (pauses.length === 2) run.clock.now -= 60_000;
      return sleep(ms);
    });
    await send(surfaceKey, PERSONAL_NEW, run, false);
    expect(pauses).toEqual([500, 500, 2_000]);
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("keeps the regular read independent of a probe still waiting for the network", async () => {
    vi.useFakeTimers();
    const run = start({});
    const blocked = Promise.withResolvers<SandboxFetchResult>();
    const entered = Promise.withResolvers<void>();
    const reads: number[] = [];
    vi.spyOn(run.auth, "getSandbox").mockImplementation(() => {
      reads.push(run.clock.now - START);
      if (reads.length === 2) {
        entered.resolve();
        return blocked.promise;
      }
      return Promise.resolve({
        kind: "ok",
        sandbox: row(reads.length === 1 ? reachable : READY),
      });
    });
    const running = send(surfaceKey, PERSONAL_NEW, run, false);
    try {
      await entered.promise;
      run.clock.now += 1_500;
      await vi.advanceTimersByTimeAsync(1_500);
      expect(reads).toEqual([0, 500, 2_000]);
    } finally {
      blocked.resolve({ kind: "ok", sandbox: row(reachable) });
      vi.useRealTimers();
      await running;
    }
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("cannot arm activation from the fallback list after a 429", async () => {
    const run = start({ lists: [listOf(row(reachable)), listOf(row(READY))] });
    answerRows(run, [READY]).mockResolvedValueOnce(throttled);
    await send(surfaceKey, PERSONAL_NEW, run, false);
    expect(run.clock.now - START).toBe(2_000);
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("stops probing on a 429 during activation", async () => {
    const run = start({ lists: [listOf(row(reachable)), listOf(row(READY))] });
    answerRows(run, [READY])
      .mockResolvedValueOnce({ kind: "ok", sandbox: row(reachable) })
      .mockResolvedValueOnce(throttled);
    await send(surfaceKey, PERSONAL_NEW, run, false);
    expect(run.auth.listReads).toBe(0);
    expect(run.clock.now - START).toBeGreaterThanOrEqual(2_000);
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("does not check settings or hand off when cancelled during a probe", async () => {
    const run = start({});
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<SandboxFetchResult>();
    const single = answerRows(run, [READY])
      .mockResolvedValueOnce({ kind: "ok", sandbox: row(reachable) })
      .mockImplementationOnce(() => {
        entered.resolve();
        return blocked.promise;
      });
    const settings = vi.spyOn(run.deps, "readSettings");
    const running = send(surfaceKey, PERSONAL_NEW, run, false);
    await entered.promise;
    useStagedSandboxStore.getState().cancel(surfaceKey);
    blocked.resolve({ kind: "ok", sandbox: row(READY) });
    await running;
    expect(single).toHaveBeenCalledTimes(2);
    expect(settings).not.toHaveBeenCalled();
    expect(stageOf(surfaceKey)?.phase).not.toBe("handoff");
  });

  it("charges both activation probes to the sixteen short rounds", async () => {
    const run = start({});
    const pending = { ...READY, phase: "proxy-reachable" } as const;
    answerRows(run, [
      reachable,
      reachable,
      reachable,
      ...Array.from({ length: 15 }, () => pending),
      READY,
    ]);
    const sleeps = vi.spyOn(run.deps, "sleep");
    await send(surfaceKey, PERSONAL_NEW, run, false);
    expect(sleeps.mock.calls.map(([ms]) => ms)).toEqual([
      500,
      500,
      1_000,
      ...Array.from({ length: 14 }, () => 250),
      2_000,
    ]);
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("sees activation before the ordinary poll but still needs the ready report", async () => {
    const run = start({});
    const single = answerRows(run, [
      { state: "creating", phase: "proxy-reachable" },
      { state: "awake", guestConfigured: true, phase: "proxy-reachable" },
      READY,
    ]);
    const settings = vi.spyOn(run.deps, "readSettings");

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
    expect(single).toHaveBeenCalledTimes(3);
    expect(settings).toHaveBeenCalledOnce();
    expect(run.clock.now - START).toBeLessThan(2_000);
  });

  it("keeps the ordinary poll deadline and pace if activation stalls", async () => {
    const run = start({});
    const reads: number[] = [];
    vi.spyOn(run.auth, "getSandbox").mockImplementation(() => {
      const elapsed = run.clock.now - START;
      reads.push(elapsed);
      run.clock.now += 200;
      return Promise.resolve<SandboxFetchResult>({
        kind: "ok",
        sandbox: row(
          elapsed < 4_400
            ? { state: "creating", phase: "proxy-reachable" }
            : READY,
        ),
      });
    });

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
    expect(reads).toEqual([0, 700, 1_400, 2_200, 4_400]);
  });

  it("does not accelerate a rate-limited create even after the proxy answers", async () => {
    const run = start({});
    answerRows(run, [
      {
        state: "creating",
        phase: "proxy-reachable",
        rateLimit: { limited: true, retryAfterAt: null },
      },
      READY,
    ]);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
    expect(run.clock.now - START).toBe(2_000);
  });

  it("gives two starts in one window each their own row", async () => {
    const ids = ["sbx_a", "sbx_b"];
    let creates = 0;
    const run = start({
      createSandbox: (): SandboxCreateFetchResult => {
        const id = ids[creates];
        creates += 1;
        return {
          kind: "ok",
          accepted: {
            sandboxId: id,
            hostId: `host-${id}`,
            sandbox: row({ id, hostId: `host-${id}`, state: "creating" }),
          },
        };
      },
    });
    vi.spyOn(run.directory, "findById").mockReturnValue(DIALABLE);
    const reads = new Map<string, number>();
    const bothAsked = Promise.withResolvers<void>();
    vi.spyOn(run.auth, "getSandbox").mockImplementation((id) => {
      const count = reads.get(id) ?? 0;
      reads.set(id, count + 1);
      const answer: SandboxFetchResult = {
        kind: "ok",
        sandbox: row({
          id,
          hostId: `host-${id}`,
          ...(count === 0 ? { state: "creating" } : READY),
        }),
      };
      return bothAsked.promise.then(() => answer);
    });
    const second = composerSurfaceKey(`one-row-b-${surfaceCount}`);

    const both = Promise.all([
      send(surfaceKey, PERSONAL_NEW, run, false),
      send(second, PERSONAL_NEW, run, false),
    ]);
    await vi.waitFor(() => expect(reads.size).toBe(2));
    bothAsked.resolve();
    await both;

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
    expect(stageOf(second)?.phase).toBe("handoff");
    expect(Object.fromEntries(reads)).toEqual({ sbx_a: 2, sbx_b: 2 });
    expect(run.auth.listReads).toBe(0);
  });

  it("reads no more once cancelled", async () => {
    const run = start({});
    const single = answerRows(run, [{ state: "creating" }]);
    const sleep = run.deps.sleep;
    const deps = {
      ...run.deps,
      sleep: async (ms: number) => {
        await sleep(ms);
        if (single.mock.calls.length === 2)
          useStagedSandboxStore.getState().cancel(surfaceKey);
      },
    };

    await send(surfaceKey, PERSONAL_NEW, { ...run, deps }, false);

    expect(single).toHaveBeenCalledTimes(2);
    expect(run.auth.listReads).toBe(0);
  });

  it.each(["stopped", "suspended"] as const)(
    "ends as rested, waking nothing, when its row reads %s",
    async (state) => {
      const run = start({});
      answerRows(run, [{ state: "creating" }, { state }]);

      await send(surfaceKey, PERSONAL_NEW, run, false);

      expect(stageOf(surfaceKey)?.failure).toEqual({ kind: "rested" });
      expect(run.wake).not.toHaveBeenCalled();
      expect(run.auth.verbs).toEqual([]);
      expect(run.auth.listReads).toBe(0);
    },
  );

  it("ends as gone on a destroyed row", async () => {
    const run = start({});
    answerRows(run, [
      { state: "creating" },
      {
        state: "destroyed",
        operation: sandboxOperationFixture({ state: "destroyed" }),
      },
    ]);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.failure).toMatchObject({ gone: true });
  });

  it("does not join its old row read or cancel another sandbox's concurrent read", async () => {
    const resting: StagedSandboxTarget = {
      kind: "existing",
      hostId: NEW_HOST_ID,
      sandboxId: SANDBOX_ID,
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    const run = start({});
    const oldA = Promise.withResolvers<SandboxFetchResult>();
    const other = Promise.withResolvers<SandboxFetchResult>();
    const single = answerRows(run, [READY])
      .mockReturnValueOnce(oldA.promise)
      .mockReturnValueOnce(other.promise);
    const oldARead = run.deps.queryClient
      .fetchQuery(sandboxRowQueryOptions(run.auth, null, SANDBOX_ID, true))
      .catch(() => "cancelled");
    const otherRead = run.deps.queryClient.fetchQuery(
      sandboxRowQueryOptions(run.auth, null, "sbx_b", true),
    );
    expect(single.mock.calls.map(([id]) => id)).toEqual([SANDBOX_ID, "sbx_b"]);

    const running = send(surfaceKey, resting, run, false);
    await vi.waitFor(() => expect(run.wake).toHaveBeenCalledTimes(1));
    expect(await oldARead).toBe("cancelled");
    expect(single.mock.calls.map(([id]) => id)).toEqual([
      SANDBOX_ID,
      "sbx_b",
      SANDBOX_ID,
    ]);
    oldA.resolve({ kind: "ok", sandbox: row({ state: "stopped" }) });
    other.resolve({
      kind: "ok",
      sandbox: row({ id: "sbx_b", state: "awake" }),
    });
    await expect(otherRead).resolves.toMatchObject({
      row: { id: "sbx_b", state: "awake" },
    });
    await running;

    expect(run.wake).toHaveBeenCalledTimes(1);
    expect(stageOf(surfaceKey)?.failure).toBeNull();
    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });
});

describe("a 404 from the one-row route", () => {
  const missing: SandboxFetchResult = {
    kind: "refused",
    status: 404,
    code: "sandbox_not_found",
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  };

  it("keeps waiting while the list cannot be read either", async () => {
    const run = start({ lists: [{ kind: "network-error", detail: "down" }] });
    const single = vi.spyOn(run.auth, "getSandbox").mockResolvedValue(missing);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.failure).toMatchObject({ kind: "timed-out" });
    // One call of each a round: neither read retries.
    expect(run.auth.listReads).toBe(single.mock.calls.length);
    expect(run.clock.sleeps).toBe(single.mock.calls.length);
  });

  it("hands off when the list still has the sandbox awake", async () => {
    const run = start({ lists: [listOf(row(READY))] });
    vi.spyOn(run.auth, "getSandbox").mockResolvedValue(missing);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(stageOf(surfaceKey)?.phase).toBe("handoff");
  });

  it("is gone only once the list omits a row it had listed", async () => {
    const run = start({
      lists: [
        listOf(row({ state: "creating" })),
        { kind: "ok", response: { sandboxes: [] } },
      ],
    });
    vi.spyOn(run.auth, "getSandbox").mockResolvedValue(missing);

    await send(surfaceKey, PERSONAL_NEW, run, false);

    expect(run.auth.listReads).toBe(2);
    expect(stageOf(surfaceKey)?.failure).toMatchObject({ code: "gone" });
  });
});

describe("a same-key retry before the catalogue answers", () => {
  it("raises the stored and the running wait when the first run's answer lands", async () => {
    const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
    let creates = 0;
    const run = start({
      createSandbox: () => {
        creates += 1;
        return creates === 1
          ? { kind: "network-error", detail: "lost" }
          : created;
      },
    });
    const read = vi
      .spyOn(run.auth, "getSandboxCatalogue")
      .mockReturnValue(catalogue.promise);
    answerRows(run, [{ state: "creating" }]);
    await send(surfaceKey, PERSONAL_NEW, run, false);
    expect(stageOf(surfaceKey)?.failure).toMatchObject({
      freshCreateKey: false,
    });
    const sleep = run.deps.sleep;
    const deps = {
      ...run.deps,
      sleep: async (ms: number) => {
        await sleep(ms);
        catalogue.resolve({
          kind: "ok",
          catalogue: budgetCatalogue(480_000),
        });
        await new Promise(setImmediate);
      },
    };

    await send(surfaceKey, PERSONAL_NEW, { ...run, deps }, false);

    const attempt = stageOf(surfaceKey)?.createAttempt;
    expect(stageOf(surfaceKey)?.failure).toMatchObject({ kind: "timed-out" });
    expect(attempt?.budgetMs).toBe(480_000);
    expect(run.clock.now - (attempt?.startedAt ?? 0)).toBe(480_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps a wait raised while the retry is still preparing its create", async () => {
    const team: StagedSandboxTarget = {
      ...PERSONAL_NEW,
      configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
    };
    const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
    let creates = 0;
    const run = start({
      createSandbox: () => {
        creates += 1;
        return creates === 1
          ? { kind: "network-error", detail: "lost" }
          : created;
      },
    });
    vi.spyOn(run.auth, "getSandboxCatalogue").mockReturnValue(
      catalogue.promise,
    );
    answerRows(run, [{ state: "creating" }]);
    await send(surfaceKey, team, run, false);
    // The retry reads its team's environment again; the catalogue stays out.
    run.deps.queryClient.removeQueries({
      queryKey: sandboxQueryKeys.teamEnvironment(run.auth, null, "team-acme"),
    });
    const environment = Promise.withResolvers<TeamEnvironmentFetchResult>();
    const read = vi
      .spyOn(run.auth, "getTeamEnvironment")
      .mockReturnValue(environment.promise);

    const retry = send(surfaceKey, team, run, false);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    catalogue.resolve({ kind: "ok", catalogue: budgetCatalogue(480_000) });
    await new Promise(setImmediate);
    environment.resolve({ kind: "ok", environmentId: "env-acme" });
    await retry;

    expect(stageOf(surfaceKey)?.createAttempt?.budgetMs).toBe(480_000);
  });
});
