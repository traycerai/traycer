import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  harness,
  DIALABLE,
  LEGACY_READY_SETTINGS,
  PERSONAL_NEW,
  row,
} from "./staged-sandbox-run-harness";
import { stagedSandboxRuns } from "./staged-sandbox-run-test-support";
import {
  runStagedSandbox,
  stagedRowPollDue,
} from "@/lib/sandboxes/staged-sandbox-run";
import { NewSandboxStart } from "@/lib/sandboxes/new-sandbox-start";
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
import type { SandboxFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxRowQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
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
  readonly answers: SandboxSummary[];
}) {
  const base = harness({}, true, 0);
  onTestFinished(() => base.directory.dispose());
  vi.spyOn(base.directory, "findById").mockReturnValue(null);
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
      createdSandboxId: "sbx_new",
      createdHostId: "host-new",
      startedAt: Date.now() - 1_000,
    });
  }
  const deps = {
    ...base.deps,
    now: () => Date.now(),
    sleep: (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    readSettings: () => Promise.resolve(LEGACY_READY_SETTINGS),
  };
  const run = options.draftStart
    ? runStagedSandbox(surfaceKey, false, { taskId: null, resume: false }, deps)
    : runWithRequest(false, options.resume ?? false, deps);
  return { base, getSandbox, run };
}

it("uses one 500 ms earlier row read for each creating phase and returns to the regular cadence", async () => {
  vi.setSystemTime(1_000_000);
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
  await vi.advanceTimersByTimeAsync(500);
  expect(stagedRowPollDue(surfaceKey)).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(stagedRowPollDue(surfaceKey)).toBe(false);
  await vi.advanceTimersByTimeAsync(2_000);

  expect(getSandbox).toHaveBeenCalledTimes(4);
  expect(readAt).toEqual([0, 500, 1_000, 3_000]);
  expect(stageOf().phase).toBe("creating");
});

it("arms one bounded early look for each creating phase", () => {
  let now = 0;
  const start = new NewSandboxStart(() => now);
  const attaching = row({ state: "creating", phase: "attaching" });
  const proxy = row({ state: "creating", phase: "proxy-reachable" });

  expect(start.earlyLook(attaching)).toBe(true);
  expect(start.earlyLook(attaching)).toBe(false);
  expect(start.earlyLook(proxy)).toBe(true);
  expect(start.earlyLook(proxy)).toBe(false);
  start.trigger = "early";
  start.beginRead();
  now = 499;
  expect(start.pollDue()).toBe(false);
  now = 500;
  expect(start.pollDue()).toBe(true);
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
])("does not add earlier polls for $label", async (options) => {
  const { getSandbox } = startRun({
    answers: [row({ state: "creating", phase: "proxy-reachable" })],
    ...options,
  });

  await vi.advanceTimersByTimeAsync(1_999);
  expect(getSandbox).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(getSandbox).toHaveBeenCalledTimes(2);
});

it("joins a mounted row read at 500 ms instead of sending a duplicate GET", async () => {
  const held = Promise.withResolvers<SandboxFetchResult>();
  const { base, getSandbox } = startRun({
    answers: [row({ state: "creating", phase: "attaching" })],
  });
  getSandbox.mockImplementationOnce(() =>
    Promise.resolve({
      kind: "ok",
      sandbox: row({ state: "creating", phase: "attaching" }),
    }),
  );
  getSandbox.mockReturnValueOnce(held.promise);

  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(400);
  const mountedRead = base.deps.queryClient.fetchQuery(
    sandboxRowQueryOptions(base.auth, null, "sbx_new", true),
  );
  await vi.advanceTimersByTimeAsync(100);

  expect(getSandbox).toHaveBeenCalledTimes(2);
  held.resolve({
    kind: "ok",
    sandbox: row({ state: "creating", phase: "proxy-reachable" }),
  });
  await mountedRead;
});

it("does not repeat a completed mounted row read at 500 ms", async () => {
  const { base, getSandbox } = startRun({
    answers: [row({ state: "creating", phase: "attaching" })],
  });
  getSandbox.mockImplementationOnce(() =>
    Promise.resolve({
      kind: "ok",
      sandbox: row({ state: "creating", phase: "attaching" }),
    }),
  );
  getSandbox.mockImplementationOnce(() =>
    Promise.resolve({
      kind: "ok",
      sandbox: row({ state: "creating", phase: "attaching" }),
    }),
  );

  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(400);
  await base.deps.queryClient.fetchQuery(
    sandboxRowQueryOptions(base.auth, null, "sbx_new", true),
  );
  expect(getSandbox).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(100);

  expect(getSandbox).toHaveBeenCalledTimes(2);
});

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

it("refreshes for a team sandbox once its row is ready and registration is missing", async () => {
  const teamTarget = {
    ...PERSONAL_NEW,
    configuration: { kind: "team", teamId: "team-1", teamName: "QA" },
  } as const;
  const { base } = startRun({
    target: teamTarget,
    answers: [
      row({
        state: "awake",
        frozen: false,
        guestConfigured: true,
        phase: "ready",
      }),
    ],
  });

  await vi.advanceTimersByTimeAsync(0);

  expect(base.directory.refreshes).toBe(2);
});

it("writes the actual start readiness timing on the delivery line after handoff", async () => {
  let now = 0;
  setSandboxDeliveryClockForTests(() => now);
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => info.mockRestore());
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
  await vi.advanceTimersByTimeAsync(500);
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
    awakeReadTrigger: "early",
    awakeAfterCreateMs: 500,
    readyToDialMs: 0,
    dialWaitFor: "none",
  });
});
