import { ringCloudRecoveryHolds } from "@/hooks/host/use-cloud-recovery-ring";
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
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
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
  const deps = {
    ...base.deps,
    now: () => Date.now(),
    sleep: (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    readSettings,
  };
  const run = options.draftStart
    ? runStagedSandbox(surfaceKey, false, { taskId: null, resume: false }, deps)
    : runWithRequest(false, options.resume ?? false, deps);
  return { base, getSandbox, readSettings, run };
}

it("keeps the 2 s row cadence while creating moves through attaching and proxy reachable", async () => {
  const startedAt = Date.now();
  const readAt: number[] = [];
  const answers = [
    row({ state: "creating", phase: "attaching" }),
    row({ state: "creating", phase: "proxy-reachable" }),
    row({ state: "creating", phase: "proxy-reachable" }),
  ];
  const { getSandbox } = startRun({ answers });
  getSandbox.mockImplementation(() => {
    readAt.push(Date.now() - startedAt);
    const answer = answers.shift() ?? row({ state: "creating" });
    return Promise.resolve({ kind: "ok", sandbox: answer });
  });

  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(2_000);
  await vi.advanceTimersByTimeAsync(2_000);

  expect(getSandbox).toHaveBeenCalledTimes(3);
  expect(readAt).toEqual([0, 2_000, 4_000]);
  expect(stageOf().phase).toBe("creating");
});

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
    { agents: true, providers: true, accountSource: "full" },
    stage,
  );
  finishSandboxDelivery("pending-delivery-timing", "delivered");

  const line = info.mock.calls.find(
    ([message]) => message === "[sandbox-delivery]",
  );
  expect(line?.[1]).toMatchObject({
    awakeWokenBy: "sleep",
    awakeRowSource: "row",
    awakeAfterCreateMs: 2_031,
    readyToDialMs: 0,
    dialWaitFor: "none",
    settingsChecks: [{ afterCreateMs: 2_031, durationMs: 0, verdict: "ready" }],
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
    { agents: true, providers: true, accountSource: "full" },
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

it("preserves the ordinary create trace through misses, fallback and retry", async () => {
  const start = Date.now();
  const trace: string[] = [];
  const { base, getSandbox, run } = startRun({ answers: [] });
  const client = base.deps.queryClient;
  const pending = row({ state: "creating", phase: "proving" });
  getSandbox.mockImplementation(() => {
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
  void run.then(() => {
    const stage = stageOf();
    trace.push(stage.phase + " " + (Date.now() - start));
    trace.push(JSON.stringify(stage.failure));
  });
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
      "{"kind":"failed","code":"failed","step":"booting","gone":false}",
    ]
  `);
});
