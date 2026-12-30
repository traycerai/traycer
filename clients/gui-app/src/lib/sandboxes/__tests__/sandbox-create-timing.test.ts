import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  beginSandboxCreateTiming,
  finishSandboxDelivery,
  markSandboxDeliveryReadiness,
  markSandboxCreate,
  recordLandingPost,
  dropSandboxCreateTiming,
  setSandboxDeliveryClockForTests,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import type {
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { budgetCatalogue } from "./sandbox-catalogue-fixture";
import {
  created,
  harness,
  NEW_HOST_ID,
  PERSONAL_NEW,
  SANDBOX_ID,
} from "./staged-sandbox-run-harness";

const TEAM_NEW: StagedSandboxTarget = {
  ...PERSONAL_NEW,
  configuration: { kind: "team", teamId: "team-acme", teamName: "Acme" },
};
const ENVIRONMENT = { kind: "ok" as const, environmentId: "env-acme" };
const CATALOGUE = { kind: "ok" as const, catalogue: budgetCatalogue(480_000) };

let sendCount = 0;
let sendId = "";
let surfaceKey = "";
/** The timing module's clock, moved only by the test. */
let at = 0;

/** A pending send this window holds, its team create staged. */
beforeEach(async () => {
  sendCount += 1;
  sendId = `send-create-timing-${sendCount}`;
  surfaceKey = pendingSendSurfaceKey(sendId);
  at = 0;
  setSandboxDeliveryClockForTests(() => at);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  usePendingSandboxSendStore.getState().add(pendingSend({ id: sendId }));
  const ownership = holdPendingSandboxSendOwnership(sendId);
  onTestFinished(() => {
    ownership.release();
    usePendingSandboxSendStore.setState({ sends: {} });
    useStagedSandboxStore.setState({ bySurface: {} });
    useAuthStore.getState().setSignedOut();
    setSandboxDeliveryClockForTests(null);
  });
  await ownership.ready;
  useStagedSandboxStore.getState().stage(surfaceKey, TEAM_NEW);
  useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
});

/** A run whose three answers the test gives, and the create lines it writes. */
function gatedRun() {
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  const environment = Promise.withResolvers<TeamEnvironmentFetchResult>();
  const catalogue = Promise.withResolvers<SandboxCatalogueFetchResult>();
  const createAnswer = Promise.withResolvers<SandboxCreateFetchResult>();
  const createLeft = Promise.withResolvers<void>();
  const { auth, deps, wake } = harness(
    {
      createSandbox: () => {
        createLeft.resolve();
        return createAnswer.promise;
      },
    },
    true,
    1_000_000,
  );
  const environmentRead = vi
    .spyOn(auth, "getTeamEnvironment")
    .mockReturnValue(environment.promise);
  vi.spyOn(auth, "getSandboxCatalogue").mockReturnValue(catalogue.promise);
  onTestFinished(() => {
    environment.resolve(ENVIRONMENT);
    catalogue.resolve(CATALOGUE);
    createAnswer.resolve(created);
    info.mockRestore();
  });
  return {
    auth,
    queryClient: deps.queryClient,
    wake,
    environment,
    environmentRead,
    catalogue,
    createAnswer,
    createLeft: createLeft.promise,
    start: (): Promise<void> =>
      runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        { ...deps, userId: "user-1" },
      ),
    lines: () =>
      info.mock.calls.filter(([message]) => message === "[sandbox-create]"),
  };
}

/** Resolves once the run's stored wait is `budgetMs`. */
function storedWait(budgetMs: number): Promise<void> {
  const stored = Promise.withResolvers<void>();
  onTestFinished(
    useStagedSandboxStore.subscribe(() => {
      if (readStagedSandbox(surfaceKey)?.createAttempt?.budgetMs === budgetMs)
        stored.resolve();
    }),
  );
  return stored.promise;
}

describe("the [sandbox-create] line", () => {
  it("says once when each step was reached from the press, and nothing else about the send", async () => {
    const gated = gatedRun();
    at = 5;
    beginSandboxCreateTiming(sendId, 0);
    at = 40;
    const running = gated.start();
    at = 100;
    gated.environment.resolve(ENVIRONMENT);
    await gated.createLeft;
    at = 180;
    const raised = storedWait(480_000);
    gated.catalogue.resolve(CATALOGUE);
    await raised;
    expect(gated.lines()).toEqual([]);
    at = 250;
    gated.createAnswer.resolve(created);
    await running;

    expect(gated.lines()).toEqual([
      [
        "[sandbox-create]",
        {
          pendingId: sendId,
          handedMs: 5,
          runMs: 40,
          environmentMs: 100,
          boundaryMs: 100,
          issuedMs: 100,
          catalogueMs: 180,
          answeredMs: 250,
        },
      ],
    ]);
  });

  it("is not written for a run whose environment read failed, whose times the next create does not carry", async () => {
    const gated = gatedRun();
    gated.environmentRead.mockResolvedValueOnce({
      kind: "network-error",
      detail: "offline",
    });
    beginSandboxCreateTiming(sendId, 0);
    at = 40;
    await gated.start();
    expect(readStagedSandbox(surfaceKey)?.failure?.kind).toBe("unavailable");
    expect(gated.auth.requests).toEqual([]);
    expect(gated.lines()).toEqual([]);

    at = 1_000;
    gated.environment.resolve(ENVIRONMENT);
    gated.createAnswer.resolve(created);
    await gated.start();

    expect(gated.auth.requests).toHaveLength(1);
    expect(gated.lines()).toEqual([
      [
        "[sandbox-create]",
        {
          pendingId: sendId,
          runMs: 0,
          environmentMs: 0,
          boundaryMs: 0,
          issuedMs: 0,
          answeredMs: 0,
        },
      ],
    ]);
  });

  it("is not written for a create superseded before its request leaves", async () => {
    const gated = gatedRun();
    gated.environment.resolve(ENVIRONMENT);
    beginSandboxCreateTiming(sendId, 0);
    let createPrepared = false;
    onTestFinished(
      gated.queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== "added") return;
        createPrepared = true;
        useStagedSandboxStore.getState().cancel(surfaceKey);
      }),
    );

    await gated.start();

    expect(createPrepared).toBe(true);
    expect(gated.auth.requests).toEqual([]);
    expect(gated.lines()).toEqual([]);
  });

  it("is not written for a run that wakes a sandbox", async () => {
    const gated = gatedRun();
    useStagedSandboxStore.getState().stage(surfaceKey, {
      kind: "existing",
      hostId: NEW_HOST_ID,
      sandboxId: SANDBOX_ID,
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    beginSandboxCreateTiming(sendId, 0);

    await gated.start();

    expect(gated.wake).toHaveBeenCalledTimes(1);
    expect(gated.auth.requests).toEqual([]);
    expect(gated.lines()).toEqual([]);
  });
});
it("emits one deferred, anonymous press line with the POST and its later join on separate clocks", async () => {
  vi.useFakeTimers();
  const info = vi.spyOn(appLogger, "info").mockImplementation(() => undefined);
  onTestFinished(() => {
    info.mockRestore();
    vi.useRealTimers();
  });
  const stage = readStagedSandbox(surfaceKey);
  if (stage === null) throw new Error("no stage");
  at = 250;
  beginSandboxCreateTiming(sendId, 0);
  at = 400;
  markSandboxCreate(sendId, "draftFlushed");
  at = 700;
  markSandboxCreate(sendId, "taskCreated");
  at = 800;
  markSandboxCreate(sendId, "run");
  recordLandingPost(
    sendId,
    stage,
    {
      issuedAt: performance.timeOrigin + 260,
      acceptedAt: performance.timeOrigin + 900,
    },
    810,
  );
  at = 1500;
  markSandboxDeliveryReadiness(
    sendId,
    { settingsReady: true, agentReady: true, modelReady: true },
    { agents: true, providers: true },
    stage,
  );
  at = 1600;
  finishSandboxDelivery(sendId, "delivered");
  const lines = () =>
    info.mock.calls.filter(([name]) => name === "[sandbox-press]");
  expect(lines()).toEqual([]);
  await vi.advanceTimersByTimeAsync(0);
  expect(lines()).toEqual([
    [
      "[sandbox-press]",
      {
        pressMs: 0,
        handoffMs: 250,
        httpIssueMs: 260,
        accepted202Ms: 900,
        flushMs: 400,
        taskCommitMs: 700,
        driverMs: 800,
        joinMs: 810,
        readyMs: 1500,
        deliveredMs: 1600,
      },
    ],
  ]);
  dropSandboxCreateTiming(sendId);
});
