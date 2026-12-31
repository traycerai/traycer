import { setDesktopWindowOnScreen } from "@/lib/dom/document-visibility";
import { QueryObserver } from "@tanstack/react-query";
import { invalidateListAfterMutation } from "@/lib/list-reads";
import { authQueryKeys } from "@/lib/query-keys";
import {
  sandboxRowQueryOptions,
  sandboxListQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  harness,
  listOf,
  DIALABLE,
  LEGACY_READY_SETTINGS,
  NEW_HOST_ID,
  PERSONAL_NEW,
  SANDBOX_ID,
  row,
} from "./staged-sandbox-run-harness";
import { stagedSandboxRuns } from "./staged-sandbox-run-test-support";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { refreshDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import { composerSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  useStagedSandboxStore,
  type StagedSandboxTarget,
  readStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { ringCloudRecoveryHolds } from "@/hooks/host/use-cloud-recovery-ring";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { appLogger } from "@/lib/logger";
import {
  finishSandboxDelivery,
  markSandboxDeliveryReadiness,
  setSandboxDeliveryClockForTests,
} from "@/lib/sandboxes/sandbox-delivery-timing";

const surfaceKey = composerSurfaceKey("sooner-poll-regression");
const { runWithRequest, stageOf } = stagedSandboxRuns(() => surfaceKey);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setSandboxDeliveryClockForTests(null);
  setup.useSetupAfter.setState(new Map(), true);
});

function startRun(options: {
  readonly target?: StagedSandboxTarget;
  readonly resume?: boolean;
  readonly openTerminal?: boolean;
  readonly sendTaken?: boolean;
  readonly draftStart?: boolean;
  readonly retainedRequest?: boolean;
  readonly primeDirectory?: boolean;
  readonly answers: SandboxSummary[];
  readonly readSettings?: StagedSandboxRunDeps["readSettings"];
}) {
  const base = harness({}, true, 0);
  onTestFinished(() => base.directory.dispose());
  vi.spyOn(base.directory, "findById").mockReturnValue(null);
  const readSettings =
    options.readSettings ?? vi.fn(() => Promise.resolve(LEGACY_READY_SETTINGS));
  const getSandbox = vi
    .spyOn(base.auth, "getSandbox")
    .mockImplementation(() => {
      const answer = options.answers.shift() ?? row({ state: "creating" });
      return Promise.resolve({ kind: "ok", sandbox: answer });
    });
  useStagedSandboxStore
    .getState()
    .stage(surfaceKey, options.target ?? PERSONAL_NEW);
  useStagedSandboxStore.getState().report(surfaceKey, {
    sendTaken: options.sendTaken ?? true,
    openTerminal: options.openTerminal ?? false,
    draftStart: options.draftStart ?? false,
  });
  if (options.retainedRequest) {
    const requestId = useStagedSandboxStore
      .getState()
      .begin(surfaceKey, false, Date.now(), false);
    if (requestId === null) throw new Error("Expected retained create key");
    useStagedSandboxStore.getState().report(surfaceKey, {
      clientRequestId: requestId,
      createdSandboxId: SANDBOX_ID,
      createdHostId: NEW_HOST_ID,
      startedAt: Date.now() - 1_000,
    });
  }
  if (options.primeDirectory) refreshDirectoryPaced(base.directory, Date.now());
  const asleep = Promise.withResolvers<void>();
  const deps = {
    ...base.deps,
    now: () => Date.now(),
    sleep: (ms: number) => {
      asleep.resolve();
      return new Promise<void>((resolve) => setTimeout(resolve, ms));
    },
    readSettings,
  };
  const run = options.draftStart
    ? runStagedSandbox(surfaceKey, false, { taskId: null, resume: false }, deps)
    : runWithRequest(false, options.resume ?? false, deps);
  return { base, getSandbox, readSettings, run, asleep: asleep.promise };
}

it.each(["proving", "attaching", "proxy-reachable"])(
  "polls just the visible target for ten seconds from %s",
  async (phase) => {
    const start = Date.now();
    const times: number[] = [];
    const { base, getSandbox } = startRun({ answers: [] });
    const list = vi.spyOn(base.auth, "listSandboxes");
    getSandbox.mockImplementation(() => {
      times.push(Date.now() - start);
      return Promise.resolve({
        kind: "ok",
        sandbox: row({
          state: "creating",
          phase: times.length === 1 ? null : phase,
        }),
      });
    });
    await vi.advanceTimersByTimeAsync(14000);
    expect(times).toEqual([
      0,
      2000,
      ...Array.from({ length: 25 }, (_, n) => 2400 + 400 * n),
      14000,
    ]);
    expect(list).not.toHaveBeenCalled();
    expect(base.directory.refreshes).toBe(1);
  },
);

it("waits for a slow mounted single and never falls back to a list on a short tick", async () => {
  const { base, getSandbox, asleep } = startRun({
    answers: [row({ state: "creating", phase: "attaching" })],
  });
  await asleep;
  const list = vi.spyOn(base.auth, "listSandboxes");
  const opts = sandboxRowQueryOptions(base.auth, null, SANDBOX_ID, true);
  const observer = new QueryObserver(base.deps.queryClient, {
    ...opts,
    refetchOnMount: false,
  });
  onTestFinished(observer.subscribe(() => {}));
  const held = Promise.withResolvers<void>();
  getSandbox
    .mockImplementationOnce(async () => {
      await held.promise;
      return {
        kind: "ok",
        sandbox: row({ state: "creating", phase: "proxy-reachable" }),
      };
    })
    .mockRejectedValueOnce(new Error("offline"));
  const mounted = observer.refetch({ cancelRefetch: false });
  await vi.advanceTimersByTimeAsync(900);
  expect(getSandbox).toHaveBeenCalledTimes(2);
  held.resolve();
  await mounted;
  await vi.advanceTimersByTimeAsync(400);
  expect(getSandbox).toHaveBeenCalledTimes(3);
  expect(list).not.toHaveBeenCalled();
});

it.each(["hidden", "cancel", "failed", "ready", "no proof", "warm"])(
  "stops or skips the short poll on %s",
  async (end) => {
    const initial = row({
      state: "creating",
      phase: end === "no proof" ? null : "attaching",
    });
    let next = initial;
    if (end === "failed") next = row({ state: "failed" });
    if (end === "ready") next = confirmedRow();
    const { base, getSandbox, asleep } = startRun({
      answers: [initial, next],
      resume: end === "warm",
      retainedRequest: end === "warm",
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    if (end === "hidden") {
      setDesktopWindowOnScreen(false);
      onTestFinished(() => setDesktopWindowOnScreen(true));
    }
    if (end === "cancel") useStagedSandboxStore.getState().clear(surfaceKey);
    await vi.advanceTimersByTimeAsync(1200);
    if (end === "failed" || end === "ready") {
      expect(getSandbox).toHaveBeenCalledTimes(2);
      if (end === "ready") expect(stageOf().phase).toBe("handoff");
      else expect(stageOf().failure?.kind).toBe("failed");
    } else {
      expect(getSandbox).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(800);
      expect(getSandbox).toHaveBeenCalledTimes(end === "cancel" ? 1 : 2);
    }
  },
);

it.each([
  {
    label: "a resumed new stage with its create key retained",
    target: PERSONAL_NEW,
    resume: true,
    sendTaken: true,
    draftStart: false,
    retainedRequest: true,
  },
  {
    label: "Start now",
    target: PERSONAL_NEW,
    resume: false,
    sendTaken: false,
    draftStart: true,
  },
  {
    label: "an open terminal",
    target: PERSONAL_NEW,
    resume: false,
    sendTaken: false,
    openTerminal: true,
    draftStart: false,
  },
])(
  "does not run the missing-registration exception for $label",
  async (options) => {
    const { base, getSandbox, readSettings } = startRun({
      primeDirectory: true,
      answers: [
        row({
          state: "awake",
          frozen: false,
          guestConfigured: true,
          phase: "ready",
        }),
      ],
      ...options,
    });

    await vi.advanceTimersByTimeAsync(0);

    expect(getSandbox).toHaveBeenCalledOnce();
    expect(base.directory.refreshes).toBe(
      options.label === "a resumed new stage with its create key retained"
        ? 1
        : 2,
    );
    expect(readSettings).not.toHaveBeenCalled();
  },
);

it.each([
  {
    label: "frozen",
    overrides: { frozen: true, guestConfigured: true, phase: "ready" },
  },
  {
    label: "not configured",
    overrides: { frozen: false, guestConfigured: false, phase: "enrolling" },
  },
  {
    label: "setup still applying",
    overrides: { frozen: false, guestConfigured: null, phase: "attaching" },
  },
])("does not refresh the directory for a $label row", async ({ overrides }) => {
  const { base } = startRun({
    answers: [row({ state: "awake", ...overrides })],
  });

  await vi.advanceTimersByTimeAsync(0);

  expect(base.directory.refreshes).toBe(1);
});

it.each([
  { label: "personal", configuration: { kind: "personal" } as const },
  {
    label: "team",
    configuration: { kind: "team", teamId: "team-1", teamName: "QA" } as const,
  },
])(
  "refreshes once for a ready $label sandbox during shared cooldown",
  async ({ configuration }) => {
    const { base, readSettings } = startRun({
      target: { ...PERSONAL_NEW, configuration },
      primeDirectory: true,
      answers: [
        row({
          state: "awake",
          frozen: false,
          guestConfigured: true,
          phase: "ready",
        }),
        row({
          state: "awake",
          frozen: false,
          guestConfigured: true,
          phase: "ready",
        }),
      ],
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(base.directory.refreshes).toBe(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(base.directory.refreshes).toBe(3);
    expect(readSettings).not.toHaveBeenCalled();
  },
);

it("writes the actual start readiness timing on the delivery line after handoff", async () => {
  vi.setSystemTime(0);
  let now = 0;
  setSandboxDeliveryClockForTests(() => now);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => info.mockRestore());
  const report = useStagedSandboxStore.getState().report;
  const reportSpy = vi
    .spyOn(useStagedSandboxStore.getState(), "report")
    .mockImplementation((key, patch) => {
      if (patch.createdSandboxId !== undefined)
        vi.setSystemTime(Date.now() + 31);
      report(key, patch);
    });
  onTestFinished(() => reportSpy.mockRestore());
  const { base } = startRun({
    answers: [
      row({ state: "creating", phase: "proxy-reachable" }),
      row({
        state: "awake",
        frozen: false,
        guestConfigured: true,
        phase: "ready",
      }),
    ],
  });
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  await vi.advanceTimersByTimeAsync(2_000);
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error("Expected staged handoff");
  expect(stage.phase).toBe("handoff");

  now = 1;
  markSandboxDeliveryReadiness(
    "pending-delivery-timing",
    { settingsReady: true, agentReady: true, modelReady: true },
    { agents: true, providers: true },
    stage,
  );
  finishSandboxDelivery("pending-delivery-timing", "delivered");

  const line = info.mock.calls.find(
    ([message]) => message === "[sandbox-delivery]",
  );
  expect(line?.[1]).toMatchObject({
    awakeWokenBy: "probe",
    awakeRowSource: "row",
    awakeAfterCreateMs: 431,
    readyToDialMs: 0,
    dialWaitFor: "none",
    settingsChecks: [{ afterCreateMs: 431, durationMs: 0, verdict: "ready" }],
  });
});

it("keeps only the first six settings checks on the delivery line", async () => {
  const applying = {
    ...LEGACY_READY_SETTINGS,
    receivedRevision: null,
    appliedRevision: 0,
  };
  const settingsAnswers = [
    null,
    applying,
    applying,
    applying,
    applying,
    applying,
    applying,
    LEGACY_READY_SETTINGS,
  ];
  let settingsIndex = 0;
  const readSettings = vi.fn<StagedSandboxRunDeps["readSettings"]>(() => {
    const answer = settingsAnswers.at(settingsIndex);
    if (answer === undefined)
      throw new Error("Settings read exceeded the scripted answers");
    settingsIndex += 1;
    if (settingsIndex === 3)
      return new Promise((resolve) => setTimeout(() => resolve(answer), 125));
    return Promise.resolve(answer);
  });
  let now = 0;
  setSandboxDeliveryClockForTests(() => now);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => info.mockRestore());
  const { base } = startRun({
    answers: Array.from({ length: 8 }, () =>
      row({
        state: "awake",
        frozen: false,
        guestConfigured: true,
        phase: "ready",
      }),
    ),
    readSettings,
  });
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));

  await vi.advanceTimersByTimeAsync(4_000);
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error("Expected staged handoff");
  expect(stage.phase).toBe("handoff");

  now = 1;
  markSandboxDeliveryReadiness(
    "pending-settings-checks",
    { settingsReady: true, agentReady: true, modelReady: true },
    { agents: true, providers: true },
    stage,
  );
  finishSandboxDelivery("pending-settings-checks", "delivered");

  const line = info.mock.calls.find(
    ([message]) => message === "[sandbox-delivery]",
  );
  expect(readSettings).toHaveBeenCalledTimes(8);
  expect(line?.[1]).toMatchObject({
    settingsChecks: [
      { afterCreateMs: 0, durationMs: 0, verdict: "unavailable" },
      { afterCreateMs: 250, durationMs: 0, verdict: "applying" },
      { afterCreateMs: 500, durationMs: 125, verdict: "applying" },
      { afterCreateMs: 875, durationMs: 0, verdict: "applying" },
      { afterCreateMs: 1_125, durationMs: 0, verdict: "applying" },
      { afterCreateMs: 1_375, durationMs: 0, verdict: "applying" },
    ],
  });
});

// Exercise ordinary pacing without opening the proof window.
const waitingRow = () => row({ state: "creating", phase: null });
const confirmedRow = () =>
  row({
    state: "awake",
    frozen: false,
    guestConfigured: true,
    phase: "ready",
  });

it("owes one fresh read when the destination rings during stale Awake", async () => {
  const firstRead = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const freshRead = Promise.withResolvers<number>();
  const started = Date.now();
  const releaseFresh = Promise.withResolvers<void>();
  const { base, getSandbox, readSettings, run } = startRun({ answers: [] });
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  getSandbox
    .mockImplementationOnce(async () => {
      firstRead.resolve();
      await release.promise;
      return {
        kind: "ok",
        sandbox: row({
          state: "awake",
          phase: "attaching",
          guestConfigured: true,
        }),
      };
    })
    .mockImplementationOnce(async () => {
      freshRead.resolve(Date.now() - started);
      await releaseFresh.promise;
      return { kind: "ok", sandbox: confirmedRow() };
    });
  await firstRead.promise;
  ringCloudRecoveryHolds(base.deps.queryClient, NEW_HOST_ID);
  ringCloudRecoveryHolds(base.deps.queryClient, NEW_HOST_ID);
  release.resolve();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await freshRead.promise).toBe(0);
  expect(stageOf().phase).toBe("creating");
  expect(readSettings).not.toHaveBeenCalled();
  releaseFresh.resolve();
  await run;
  expect(stageOf().phase).toBe("handoff");
  expect(getSandbox).toHaveBeenCalledTimes(2);
  expect(readSettings).toHaveBeenCalledOnce();
});

it.each(["destination", "another host"])(
  "only wakes the waiting poll for a ring from %s",
  async (source) => {
    const { base, getSandbox, run, asleep } = startRun({
      answers: [waitingRow(), confirmedRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    const started = Date.now();
    const issued = Promise.withResolvers<number>();
    const read = getSandbox.getMockImplementation();
    if (!read) throw new Error("Missing row reader");
    getSandbox
      .mockImplementationOnce(read)
      .mockImplementationOnce((...args) => {
        issued.resolve(Date.now() - started);
        return read(...args);
      });
    await asleep;
    ringCloudRecoveryHolds(
      base.deps.queryClient,
      source === "destination" ? NEW_HOST_ID : "elsewhere",
    );
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(await issued.promise).toBe(source === "destination" ? 0 : 2000);
    expect(stageOf().phase).toBe("handoff");
  },
);

it("does not spend a ring by joining a mounted reader's pre-ring request", async () => {
  const { base, getSandbox, asleep, run, readSettings } = startRun({
    answers: [waitingRow()],
  });
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  await asleep;
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<number>();
  getSandbox
    .mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { kind: "ok", sandbox: waitingRow() };
    })
    .mockImplementationOnce(() => {
      fresh.resolve(Date.now());
      return Promise.resolve({ kind: "ok", sandbox: confirmedRow() });
    });
  const client = base.deps.queryClient;
  const mounted = client.fetchQuery(
    sandboxRowQueryOptions(base.auth, null, SANDBOX_ID, true),
  );
  await started.promise;
  const join = vi.spyOn(client, "fetchQuery");
  ringCloudRecoveryHolds(client, NEW_HOST_ID);
  await vi.waitFor(() => expect(join).toHaveBeenCalledOnce());
  expect(readSettings).not.toHaveBeenCalled();
  const releasedAt = Date.now();
  release.resolve();
  await mounted;
  await vi.advanceTimersByTimeAsync(2000);
  await run;
  expect(await fresh.promise).toBe(releasedAt);
  expect(stageOf().phase).toBe("handoff");
  expect(getSandbox).toHaveBeenCalledTimes(3);
});

it.each(["list-only", "failed row"])(
  "only spends a ring when a fresh single precedes the pre-ring list join (%s)",
  async (source) => {
    const { base, getSandbox, asleep, run, readSettings } = startRun({
      answers: [waitingRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    if (source === "list-only") {
      Object.defineProperty(base.auth, "getSandbox", {
        value: undefined,
        configurable: true,
      });
    } else {
      getSandbox.mockRejectedValue(new Error("row unavailable"));
    }
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const fresh = Promise.withResolvers<number>();
    const list = vi
      .spyOn(base.auth, "listSandboxes")
      .mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return listOf(waitingRow());
      })
      .mockImplementationOnce(() => {
        fresh.resolve(Date.now());
        return Promise.resolve(listOf(confirmedRow()));
      });
    const client = base.deps.queryClient;
    const options = sandboxListQueryOptions(base.auth, null, true);
    const mounted = client.fetchQuery(options);
    await started.promise;
    const join = vi.spyOn(client, "fetchQuery");
    ringCloudRecoveryHolds(client, NEW_HOST_ID);
    await vi.waitFor(() =>
      expect(join).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: options.queryKey }),
      ),
    );
    expect(readSettings).not.toHaveBeenCalled();
    const releasedAt = Date.now();
    release.resolve();
    await mounted;
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(await fresh.promise).toBe(
      releasedAt + (source === "list-only" ? 0 : 2000),
    );
    expect(stageOf().phase).toBe("handoff");
    expect(list).toHaveBeenCalledTimes(2);
  },
);

it("spends the ring on a fresh unready row even with an older list pending", async () => {
  const { base, getSandbox, asleep, run } = startRun({
    answers: [waitingRow(), waitingRow(), confirmedRow()],
  });
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  await asleep;
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.spyOn(base.auth, "listSandboxes").mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return listOf(waitingRow());
  });
  const client = base.deps.queryClient;
  const mounted = client.fetchQuery(
    sandboxListQueryOptions(base.auth, null, true),
  );
  await started.promise;
  const read = getSandbox.getMockImplementation();
  if (!read) throw new Error("Missing row reader");
  const times: number[] = [];
  getSandbox.mockImplementation((...args) => {
    times.push(Date.now());
    return read(...args);
  });
  const ringAt = Date.now();
  ringCloudRecoveryHolds(client, NEW_HOST_ID);
  await vi.advanceTimersByTimeAsync(2000);
  await run;
  release.resolve();
  await mounted;
  expect(times).toEqual([ringAt, ringAt + 2000]);
  expect(stageOf().phase).toBe("handoff");
});

it.each(["finishes before fallback", "fails after joining"])(
  "paces the next read when the older list %s and the first fresh list fails",
  async (order) => {
    const { base, getSandbox, asleep, run } = startRun({
      answers: [waitingRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    const rowStarted = Promise.withResolvers<void>();
    const releaseRow = Promise.withResolvers<void>();
    getSandbox
      .mockRejectedValue(new Error("row unavailable"))
      .mockImplementationOnce(async () => {
        rowStarted.resolve();
        await releaseRow.promise;
        throw new Error("first row unavailable");
      });
    const old = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const fresh: number[] = [];
    vi.spyOn(base.auth, "listSandboxes")
      .mockImplementationOnce(async () => {
        started.resolve();
        await old.promise;
        return listOf(waitingRow());
      })
      .mockImplementation(() => {
        fresh.push(Date.now());
        return fresh.length === 1
          ? Promise.reject(new Error("list unavailable"))
          : Promise.resolve(listOf(confirmedRow()));
      });
    const client = base.deps.queryClient;
    const options = sandboxListQueryOptions(base.auth, null, true);
    const mounted = client
      .fetchQuery({ ...options, retry: false })
      .catch(() => null);
    await started.promise;
    const fetches = vi.spyOn(client, "fetchQuery");
    ringCloudRecoveryHolds(client, NEW_HOST_ID);
    await rowStarted.promise;
    if (order === "finishes before fallback") {
      old.resolve();
      await mounted;
      releaseRow.resolve();
    } else {
      releaseRow.resolve();
      await vi.waitFor(() =>
        expect(fetches).toHaveBeenCalledWith(
          expect.objectContaining({ queryKey: options.queryKey }),
        ),
      );
      old.reject(new Error("old list failed"));
      await mounted;
    }
    const now = Date.now();
    await vi.advanceTimersByTimeAsync(2000);
    if (order === "fails after joining") {
      // The failed single already spent the ring. Its first fresh list
      // starts at the ordinary poll, then fails and waits one more poll.
      await vi.advanceTimersByTimeAsync(2000);
    }
    await run;
    expect(fresh).toEqual(
      order === "fails after joining"
        ? [now + 2000, now + 4000]
        : [now, now + 2000],
    );
    expect(stageOf().phase).toBe("handoff");
  },
);

it.each([
  ["first", "success"],
  ["first", "failure"],
  ["follow-up", "success"],
  ["follow-up", "failure"],
] as const)(
  "counts an independent post-ring list joined on the %s round on %s",
  async (round, result) => {
    const { base, getSandbox, asleep, run } = startRun({
      answers: [waitingRow(), confirmedRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    const started = Promise.withResolvers<void>();
    const releaseRow = Promise.withResolvers<void>();
    const releaseList = Promise.withResolvers<void>();
    const read = getSandbox.getMockImplementation();
    if (!read) throw new Error("Missing row reader");
    const next = Promise.withResolvers<number>();
    const releasePoll = Promise.withResolvers<void>();
    getSandbox.mockImplementationOnce(async () => {
      started.resolve();
      await releaseRow.promise;
      if (round === "follow-up") return { kind: "ok", sandbox: waitingRow() };
      throw new Error("row unavailable");
    });
    if (round === "follow-up")
      getSandbox.mockRejectedValueOnce(new Error("row unavailable"));
    getSandbox.mockImplementationOnce(async (...args) => {
      next.resolve(Date.now());
      await releasePoll.promise;
      return read(...args);
    });
    const list = vi
      .spyOn(base.auth, "listSandboxes")
      .mockImplementationOnce(async () => {
        await releaseList.promise;
        if (result === "failure") throw new Error("list unavailable");
        return listOf(waitingRow());
      });
    const client = base.deps.queryClient;
    const rowRead = client
      .fetchQuery(sandboxRowQueryOptions(base.auth, null, SANDBOX_ID, true))
      .catch(() => null);
    await started.promise;
    const beforeRing = getSandbox.mock.calls.length;
    ringCloudRecoveryHolds(client, NEW_HOST_ID);
    const options = sandboxListQueryOptions(base.auth, null, true);
    const listRead = client
      .fetchQuery({ ...options, retry: false })
      .catch(() => null);
    const join = vi.spyOn(client, "fetchQuery");
    releaseRow.resolve();
    await vi.waitFor(() =>
      expect(join).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: options.queryKey }),
      ),
    );
    expect(getSandbox.mock.calls.length - beforeRing).toBe(
      round === "first" ? 0 : 1,
    );
    const now = Date.now();
    releaseList.resolve();
    await Promise.all([rowRead, listRead]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await next.promise).toBe(now + 2000);
    expect(list).toHaveBeenCalledOnce();
    // The normal poll may refresh the cached list when it sees Awake.
    releasePoll.resolve();
    await run;
  },
);

it.each([
  ["list-only", "cached", 1],
  ["failed single", "cached", 1],
  ["list-only", "empty", 1],
  ["failed single", "empty", 1],
  ["list-only", "cached", 2],
  ["failed single", "empty", 2],
] as const)(
  "paces a cancelled list for %s with %s data after %i rings",
  async (source, cache, rings) => {
    const { base, getSandbox, asleep, run, readSettings } = startRun({
      answers: [waitingRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    const client = base.deps.queryClient;
    const options = sandboxListQueryOptions(base.auth, null, true);
    const list = vi.spyOn(base.auth, "listSandboxes");
    if (cache === "cached") {
      list.mockResolvedValueOnce(listOf(waitingRow()));
      await client.fetchQuery(options);
    }
    const before = client.getQueryData(options.queryKey);
    expect(before !== undefined).toBe(cache === "cached");
    if (source === "list-only") {
      Object.defineProperty(base.auth, "getSandbox", {
        value: undefined,
        configurable: true,
      });
    } else getSandbox.mockRejectedValue(new Error("row unavailable"));
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const times: number[] = [];
    list.mockImplementation(async () => {
      times.push(Date.now());
      if (times.length === 1) {
        started.resolve();
        await release.promise;
      }
      return listOf(confirmedRow());
    });
    const now = Date.now();
    ringCloudRecoveryHolds(client, NEW_HOST_ID);
    await started.promise;
    if (rings === 2) ringCloudRecoveryHolds(client, NEW_HOST_ID);
    // A different wake cancels the account list but leaves this row alone.
    await client.cancelQueries({ queryKey: options.queryKey, exact: true });
    expect(client.getQueryData(options.queryKey)).toBe(before);
    expect(readSettings).not.toHaveBeenCalled();
    release.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(times).toEqual([now, rings === 2 ? now : now + 2000]);
    expect(stageOf().phase).toBe("handoff");
  },
);

it.each([
  ["failed single", "before", "success"],
  ["list only", "before", "success"],
  ["failed single", "after", "success"],
  ["list only", "after", "success"],
  ["failed single", "none", "success"],
  ["list only", "none", "success"],
  ["failed single", "before", "rejection"],
  ["failed single", "after", "rejection"],
  ["list only", "before", "network error"],
  ["list only", "after", "network error"],
] as const)(
  "paces the list adopted after invalidation (%s, ring %s replacement, %s)",
  async (mode, edge, outcome) => {
    const { base, getSandbox, asleep, run } = startRun({
      answers: [waitingRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    await asleep;
    const client = base.deps.queryClient;
    const opts = sandboxListQueryOptions(
      base.auth,
      null,
      true,
      "sandbox-row:retry",
    );
    const held = Promise.withResolvers<void>();
    onTestFinished(() => held.resolve());
    const entered = Promise.withResolvers<void>();
    const freshEntered = Promise.withResolvers<void>();
    const releaseFresh = Promise.withResolvers<void>();
    const times: number[] = [];
    vi.spyOn(base.auth, "listSandboxes")
      .mockResolvedValueOnce(listOf(waitingRow()))
      .mockImplementationOnce(async () => {
        entered.resolve();
        await held.promise;
        return listOf(waitingRow());
      })
      .mockImplementationOnce(async () => {
        times.push(Date.now());
        freshEntered.resolve();
        await releaseFresh.promise;
        if (outcome === "rejection") throw new Error("list unavailable");
        if (outcome === "network error")
          return { kind: "network-error", detail: "unavailable" };
        return listOf(waitingRow());
      })
      .mockImplementation(() => {
        times.push(Date.now());
        return Promise.resolve(listOf(confirmedRow()));
      });
    await client.fetchQuery({ ...opts, staleTime: 0, retry: false });
    const observer = new QueryObserver(client, {
      ...opts,
      refetchOnMount: false,
      retry: false,
    });
    const off = observer.subscribe(() => {});
    onTestFinished(off);
    if (mode === "list only")
      Object.defineProperty(base.auth, "getSandbox", {
        value: undefined,
        configurable: true,
      });
    else getSandbox.mockRejectedValue(new Error("single unavailable"));
    await vi.advanceTimersByTimeAsync(2000);
    await entered.promise;
    const when = Date.now();
    if (edge === "before") ringCloudRecoveryHolds(client, NEW_HOST_ID);
    const replacement = invalidateListAfterMutation(client, {
      queryKey: authQueryKeys.registeredHostsAll(),
    });
    await freshEntered.promise;
    if (edge === "after") ringCloudRecoveryHolds(client, NEW_HOST_ID);
    releaseFresh.resolve();
    await replacement;
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(stageOf().phase).toBe("handoff");
    expect(times.map((t) => t - when)).toEqual([
      0,
      edge === "after" ? 0 : 2000,
    ]);
  },
);

it("opens one proof window from a mounted answer and spaces requests from completion", async () => {
  const { base, getSandbox, asleep } = startRun({ answers: [waitingRow()] });
  await asleep;
  const start = Date.now();
  const times: number[] = [];
  getSandbox.mockImplementation(async () => {
    times.push(Date.now() - start);
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    return {
      kind: "ok",
      sandbox: row({ state: "creating", phase: "proving" }),
    };
  });
  const mounted = base.deps.queryClient.fetchQuery(
    sandboxRowQueryOptions(base.auth, null, SANDBOX_ID, true),
  );
  await vi.advanceTimersByTimeAsync(100);
  await mounted;
  await vi.advanceTimersByTimeAsync(10000);
  // The mounted read runs at 0. Each ordinary round still starts 2 s
  // after its predecessor settles. Only the probes wait 100 + 400 ms.
  const ordinary = [2000, 4100, 6200, 8300];
  expect(times).toEqual([
    0,
    500,
    1000,
    1500,
    ...ordinary
      .flatMap((at) => [0, 500, 1000, 1500, 2000].map((offset) => at + offset))
      .filter((at) => at <= 10100),
  ]);
});

const provingRow = () => row({ state: "creating", phase: "proving" });

it.each([
  ["ordinary", 2],
  ["failed probe", 3],
  ["unsupported", 1],
] as const)(
  "keeps the ordinary 2 s list fallback and cached row (%s)",
  async (mode, singles) => {
    const { base, getSandbox, asleep, run } = startRun({
      answers: [mode === "ordinary" ? waitingRow() : provingRow()],
    });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
    const list = vi
      .spyOn(base.auth, "listSandboxes")
      .mockResolvedValue(listOf(confirmedRow()));
    await asleep;
    const key = sandboxRowQueryOptions(
      base.auth,
      null,
      SANDBOX_ID,
      true,
    ).queryKey;
    const cached = base.deps.queryClient.getQueryState(key);
    expect(cached?.data?.row?.phase).toBe(
      mode === "ordinary" ? null : "proving",
    );
    if (mode === "unsupported")
      Object.defineProperty(base.auth, "getSandbox", {
        value: undefined,
        configurable: true,
      });
    getSandbox.mockRejectedValue(new Error("single unavailable"));
    await vi.advanceTimersByTimeAsync(1999);
    expect.soft(base.deps.queryClient.getQueryState(key)).toBe(cached);
    expect
      .soft(getSandbox)
      .toHaveBeenCalledTimes(mode === "failed probe" ? 2 : 1);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stageOf().phase).toBe("handoff");
    await run;
    expect(getSandbox).toHaveBeenCalledTimes(singles);
    expect(list).toHaveBeenCalledOnce();
  },
);

it("ignores a late ready probe after the ordinary deadline and still answers a newer ring", async () => {
  const { base, getSandbox, asleep, readSettings } = startRun({
    answers: [provingRow()],
  });
  await asleep;
  const held = Promise.withResolvers<void>();
  const client = base.deps.queryClient;
  const key = sandboxRowQueryOptions(
    base.auth,
    null,
    SANDBOX_ID,
    true,
  ).queryKey;
  getSandbox
    .mockImplementationOnce(async () => {
      await held.promise;
      return { kind: "ok", sandbox: confirmedRow() };
    })
    .mockResolvedValue({ kind: "ok", sandbox: waitingRow() });
  await vi.advanceTimersByTimeAsync(2000);
  expect(getSandbox).toHaveBeenCalledTimes(3);
  const newer = client.getQueryState(key);
  expect(newer?.data?.row?.phase).toBeNull();
  held.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(client.getQueryState(key)).toBe(newer);
  expect(readSettings).not.toHaveBeenCalled();
  expect(setup.setupFor(NEW_HOST_ID)?.stamp).toBeFalsy();
  expect(getSandbox).toHaveBeenCalledTimes(3);
  ringCloudRecoveryHolds(client, NEW_HOST_ID);
  await vi.advanceTimersByTimeAsync(1);
  expect(getSandbox).toHaveBeenCalledTimes(4);
});

it("lets a mounted ordinary reader fall back during a held probe", async () => {
  const { base, getSandbox, asleep } = startRun({ answers: [provingRow()] });
  await asleep;
  const held = Promise.withResolvers<void>();
  const list = vi
    .spyOn(base.auth, "listSandboxes")
    .mockResolvedValue(listOf(waitingRow()));
  getSandbox
    .mockImplementationOnce(async () => {
      await held.promise;
      return { kind: "ok", sandbox: confirmedRow() };
    })
    .mockRejectedValue(new Error("ordinary single failed"));
  await vi.advanceTimersByTimeAsync(401);
  const opts = sandboxRowQueryOptions(base.auth, null, SANDBOX_ID, true);
  const ordinary = base.deps.queryClient.fetchQuery({ ...opts, staleTime: 0 });
  held.resolve();
  expect((await ordinary)?.kind).toBe("list");
  expect(list).toHaveBeenCalledOnce();
});

it("does not extend the ten-second window when wall time goes backwards", async () => {
  const { getSandbox, asleep } = startRun({ answers: [provingRow()] });
  await asleep;
  getSandbox.mockResolvedValue({ kind: "ok", sandbox: provingRow() });
  await vi.advanceTimersByTimeAsync(1000);
  vi.setSystemTime(Date.now() - 5000);
  await vi.advanceTimersByTimeAsync(9000);
  const reads = getSandbox.mock.calls.length;
  expect(reads).toBeLessThanOrEqual(31);
  await vi.advanceTimersByTimeAsync(1999);
  expect(getSandbox).toHaveBeenCalledTimes(reads);
});

it("does not open a proof window for the same id on a different host", async () => {
  const { getSandbox, asleep } = startRun({
    answers: [{ ...provingRow(), hostId: "other-host" }],
  });
  await asleep;
  await vi.advanceTimersByTimeAsync(1999);
  expect(getSandbox).toHaveBeenCalledOnce();
});

it("preserves the applying pause after the proof window expires", async () => {
  const { getSandbox, asleep } = startRun({ answers: [provingRow()] });
  await asleep;
  getSandbox.mockResolvedValue({ kind: "ok", sandbox: provingRow() });
  await vi.advanceTimersByTimeAsync(10000);
  getSandbox.mockResolvedValue({
    kind: "ok",
    sandbox: row({ state: "awake", phase: "attaching", guestConfigured: true }),
  });
  await vi.advanceTimersByTimeAsync(2000);
  const reads = getSandbox.mock.calls.length;
  expect(stageOf().step).toBe("applying");
  await vi.advanceTimersByTimeAsync(250);
  expect(getSandbox).toHaveBeenCalledTimes(reads + 1);
});

it.each([
  ["failed", row({ state: "failed" })],
  [
    "frozen",
    row({
      state: "awake",
      frozen: true,
      phase: "ready",
      guestConfigured: true,
    }),
  ],
] as const)(
  "a probe answering %s does not move the failure ahead of the ordinary round",
  async (_name, bad) => {
    const { getSandbox, asleep } = startRun({ answers: [provingRow()] });
    await asleep;
    getSandbox.mockResolvedValue({ kind: "ok", sandbox: bad });
    await vi.advanceTimersByTimeAsync(401);
    expect(stageOf().failure).toBeNull();
    await vi.advanceTimersByTimeAsync(1599);
    expect(stageOf().failure).not.toBeNull();
  },
);
it("counts single reads when the single route fails slowly", async () => {
  const { base, getSandbox, asleep } = startRun({ answers: [provingRow()] });
  await asleep;
  const list = vi
    .spyOn(base.auth, "listSandboxes")
    .mockResolvedValue(listOf(provingRow()));
  const from = Date.now();
  const at: number[] = [];
  getSandbox.mockImplementation(() => {
    at.push(Date.now() - from);
    return new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error("slow single")), 2500),
    );
  });
  await vi.advanceTimersByTimeAsync(20000);
  expect(list).toHaveBeenCalledTimes(4);
  expect(at).toHaveLength(6);
});

it("allows one timed probe per wait, coalesces each ring burst and stops at window close", async () => {
  const { base, getSandbox, asleep } = startRun({ answers: [provingRow()] });
  await asleep;
  const start = Date.now();
  const extra: number[] = [];
  const key = sandboxRowQueryOptions(
    base.auth,
    null,
    SANDBOX_ID,
    true,
  ).queryKey;
  const client = base.deps.queryClient;
  getSandbox.mockImplementation(() => {
    if (client.getQueryState(key)?.fetchStatus !== "fetching")
      extra.push(Date.now() - start);
    return Promise.resolve({ kind: "ok", sandbox: provingRow() });
  });
  for (const tick of [900, 2000, 8000]) {
    await vi.advanceTimersByTimeAsync(tick);
    for (let i = 0; i < 3; i++) ringCloudRecoveryHolds(client, NEW_HOST_ID);
  }
  await vi.advanceTimersByTimeAsync(3000);
  expect(extra).toEqual([400, 900, 2900]);
  expect(getSandbox).toHaveBeenCalledTimes(10);
});

it("publishes a clean timed answer to the cached list before create hands off", async () => {
  const { base, asleep, run } = startRun({
    answers: [provingRow(), confirmedRow()],
  });
  onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
  vi.spyOn(base.directory, "findById").mockReturnValue(DIALABLE);
  await asleep;
  const key = sandboxListQueryOptions(base.auth, null, true).queryKey;
  const client = base.deps.queryClient;
  const other = { ...provingRow(), id: "another" };
  client.setQueryData<SandboxListResponse>(
    key,
    { sandboxes: [other, provingRow()] },
    { updatedAt: 42 },
  );
  await vi.advanceTimersByTimeAsync(401);
  expect(stageOf().phase).toBe("handoff");
  await run;
  expect(client.getQueryData(key)?.sandboxes).toEqual([other, confirmedRow()]);
  expect(client.getQueryState(key)?.dataUpdatedAt).toBe(42);
});

it("leaves an in-flight list alone even if a ready probe returns first", async () => {
  const { base, asleep, getSandbox, readSettings } = startRun({
    answers: [provingRow(), confirmedRow()],
  });
  const client = base.deps.queryClient;
  await asleep;
  const key = sandboxRowQueryOptions(
    base.auth,
    null,
    SANDBOX_ID,
    true,
  ).queryKey;
  const before = client.getQueryState(key);
  await vi.advanceTimersByTimeAsync(100);
  const held = Promise.withResolvers<void>();
  vi.spyOn(base.auth, "listSandboxes").mockImplementation(async () => {
    await held.promise;
    return listOf(provingRow());
  });
  const list = client.fetchQuery(
    sandboxListQueryOptions(base.auth, null, true),
  );
  await vi.advanceTimersByTimeAsync(301);
  held.resolve();
  expect((await list)?.sandboxes[0]).toEqual(provingRow());
  expect(client.getQueryState(key)).toBe(before);
  expect(getSandbox).toHaveBeenCalledOnce();
  expect(readSettings).not.toHaveBeenCalled();
});

// Captured on main 7ed9d566de with the same clock and transport script.
it("preserves the ordinary create trace through misses, fallback and retry", async () => {
  const start = Date.now();
  const trace: string[] = [];
  const { base, getSandbox, run } = startRun({ answers: [] });
  const client = base.deps.queryClient;
  const key = sandboxRowQueryOptions(
    base.auth,
    null,
    SANDBOX_ID,
    true,
  ).queryKey;
  const pending = row({ state: "creating", phase: "proving" });
  getSandbox.mockImplementation(() => {
    if (client.getQueryState(key)?.fetchStatus !== "fetching")
      return Promise.resolve({ kind: "ok", sandbox: row({ state: "failed" }) });
    const at = Date.now() - start;
    trace.push("single " + at);
    if (at === 0) return Promise.resolve({ kind: "ok", sandbox: pending });
    return Promise.reject(new Error("unavailable"));
  });
  vi.spyOn(base.auth, "listSandboxes").mockImplementation(() => {
    const at = Date.now() - start;
    trace.push("fallback " + at);
    if (at < 3000) return Promise.reject(new Error("offline"));
    return Promise.resolve(
      listOf(at < 5000 ? pending : row({ state: "failed" })),
    );
  });
  void run.then(() => trace.push(stageOf().phase + " " + (Date.now() - start)));
  for (const tick of [1900, 2000, 2000]) {
    await vi.advanceTimersByTimeAsync(tick);
    ringCloudRecoveryHolds(client, NEW_HOST_ID);
  }
  await vi.advanceTimersByTimeAsync(5000);
  expect(trace).toMatchInlineSnapshot(`
    [
      "single 0",
      "single 2000",
      "fallback 2000",
      "single 4000",
      "fallback 4000",
      "single 6000",
      "fallback 6000",
      "creating 6000",
    ]
  `);
});
