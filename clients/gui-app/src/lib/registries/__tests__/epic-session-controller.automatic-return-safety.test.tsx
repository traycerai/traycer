/** Safety and progress edges for a retried automatic return. */
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const { constructedHandles } = vi.hoisted(() => ({
  constructedHandles: [] as OpenEpicStoreHandle[],
}));

vi.mock(
  "@/lib/registries/epic-session-handle-factory",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/registries/epic-session-handle-factory")
      >();
    return {
      ...actual,
      createEpicSessionHandle: (
        spec: Parameters<typeof actual.createEpicSessionHandle>[0],
      ) => {
        const handle = actual.createEpicSessionHandle(spec);
        constructedHandles.push(handle);
        return handle;
      },
    };
  },
);

import {
  documentParagraphs,
  openTaskLanes,
  openWaitRigWithLocalHostClient,
  WAIT_RIG_BASE_TEXT,
  useWaitRigHooks,
  waitForWorkerOutcome,
  type WaitRig,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStatusLaneSnapshot,
  type CapturedPoolBodyLane,
  type CapturedPoolTaskSession,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  expectTypedWordsOnce,
  openAllOnPoolWithLocalHostClient,
  openAllOnPoolWithTwoLocalHostClients,
  setTaskLanes,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { appLogger, type AppLogValue } from "@/lib/logger";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const POOL_SESSION = 1;

function reportTaskContinuity(
  session: CapturedPoolTaskSession,
  status: "open" | "reconnecting",
  continuity: "held" | "continued" | null,
): void {
  assertPoolTaskLanes(session, "expected the computer's task lanes");
  session.status.onConnectionStatus(status, null, null, continuity);
  session.state.onConnectionStatus(status, null, null, continuity);
}

function waitForBodyProgressToClear(
  rig: WaitRig,
  artifactId: string,
): Promise<void> {
  const hasProgress = (): boolean =>
    rig.registry.bodyProgressForTests(rig.epicId, artifactId) !== null;
  if (!hasProgress()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = rig.registry.subscribe(() => {
      if (hasProgress()) return;
      unsubscribe();
      resolve();
    });
  });
}

function waitForRetainedBuffersToClear(rig: WaitRig): Promise<void> {
  const hasRetainedBuffers = (): boolean =>
    rig.registry.retainedCountForTests(rig.epicId) > 0;
  if (!hasRetainedBuffers()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = rig.registry.subscribe(() => {
      if (hasRetainedBuffers()) return;
      unsubscribe();
      resolve();
    });
  });
}

async function startAutomaticReturn(name: string): Promise<WaitRig> {
  const rig = await openAllOnPoolWithLocalHostClient(name, 1);
  await rig.triggerReturn({ sessionIndex: 2, explicit: false });
  return rig;
}

describe("automatic return safety and progress", () => {
  useWaitRigHooks();

  it("retries the selected silent computer on a fenced pool without presenting it writable", async () => {
    vi.useFakeTimers();
    const rig = await startAutomaticReturn("return-fenced-silent-candidate");
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "computer",
      hostId: "host-a",
    });
    await rig.fencePoolAndWait();
    expect(rig.presentation()).toMatchObject({
      kind: "establishing",
      targetHostId: "host-a",
    });
    const commandId = await rig.poolHandle.store
      .getState()
      .enqueueWriteCommand({
        kind: "update-epic-title",
        title: "write on a fenced pool",
        updatedAt: 9000,
      });
    expect(commandId).toBeNull();

    const { records } = fakeDurableStreamTransports();
    const beforeDeadline = records.length;
    const firstReplacementIndex = rig.spy.sessions.length;
    const silent = rig.spy.sessions.at(-1);
    assertTestFixture(silent, "expected a live candidate on the fenced pool");
    let failedHostCallbackFired = false;
    const unsubscribeFailedHost = rig.controller.subscribe(() => {
      const presentation = rig.presentation();
      if (
        presentation.kind !== "failed" ||
        presentation.targetHostId !== "host-a"
      )
        return;
      failedHostCallbackFired = true;
      unsubscribeFailedHost();
      rig.republishSelection();
    });

    await advance(14_999);
    expect(records).toHaveLength(beforeDeadline);
    expect(silent.statusClosed).toBe(false);
    await advance(1);
    expect(failedHostCallbackFired).toBe(true);
    expect(silent.statusClosed).toBe(true);
    expect
      .soft(records.slice(beforeDeadline).map(({ hostId }) => hostId))
      .toEqual(["host-a"]);
    const firstReplacement = rig.candidateAt(firstReplacementIndex);
    expect.soft(firstReplacement.session.statusClosed).toBe(false);
    const failure = { kind: "failed", targetHostId: "host-a" };
    const pending = { ...failure, successorPending: true };
    expect.soft(rig.presentation()).toMatchObject(pending);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);

    const beforeWake = records.length;
    const next = rig.spy.sessions.length;
    await advance(15_000);
    expect(rig.presentation()).toMatchObject(failure);
    expect(rig.presentation()).not.toHaveProperty("successorPending");
    await advance(4_999);
    expect(records).toHaveLength(beforeWake);
    expect(rig.presentation()).toMatchObject(failure);
    expect(rig.presentation()).not.toHaveProperty("successorPending");
    await advance(1);
    expect(records.slice(beforeWake).map(({ hostId }) => hostId)).toEqual([
      "host-a",
    ]);
    expect(rig.presentation()).toMatchObject(pending);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    await rig.openCandidateAndWait(next);
    expect(rig.presentation()).toMatchObject({
      kind: "ready",
      targetHostId: "host-a",
    });
  });

  it("lets controller Retry preempt the delayed redial after two construction failures on a fenced pool", async () => {
    vi.useFakeTimers();
    const rig = await startAutomaticReturn(
      "return-fenced-construction-retry-preempts-wake",
    );
    const currentFactory = getEpicRuntimeWorkerFactoryOverride();
    assertTestFixture(
      currentFactory,
      "expected the configured runtime worker factory",
    );
    let constructions = 0;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      constructions += 1;
      if (constructions < 3)
        throw new Error(
          "candidate worker construction is temporarily unavailable",
        );
      return currentFactory();
    });

    const info = vi.spyOn(appLogger, "info");
    await rig.fencePoolAndWait();
    expect(constructions).toBe(2);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ reason: "construction", delayMs: 5_000 }),
    );
    const failure = { kind: "failed", targetHostId: "host-a" };
    expect(rig.presentation()).toMatchObject(failure);
    const { records } = fakeDurableStreamTransports();
    const before = records.length;
    const next = rig.spy.sessions.length;
    await advance(4_999);
    expect(records).toHaveLength(before);
    expect(rig.presentation()).not.toHaveProperty("successorPending");
    act(() => rig.controller.retry(rig.epicId));
    const pending = { ...failure, successorPending: true };
    expect(rig.presentation()).toMatchObject(pending);
    expect(constructions).toBe(3);
    expect(records.slice(before).map(({ hostId }) => hostId)).toEqual([
      "host-a",
    ]);
    const retry = rig.candidateAt(next);
    await advance(1);
    expect(records).toHaveLength(before + 1);
    expect(retry.session.statusClosed).toBe(false);
    expect(rig.presentation()).toMatchObject(pending);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("preserves the selected target and the delay when the pool worker dies during backoff", async () => {
    vi.useFakeTimers();
    const rig = await startAutomaticReturn("return-lost-pool-in-backoff");
    await advance(15_000);
    await advance(15_000);
    expect(rig.presentation()).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    const { records } = fakeDurableStreamTransports();
    const before = records.length;
    const next = rig.spy.sessions.length;
    rig.poolDies();
    const failure = { kind: "failed", targetHostId: "host-a" };
    expect(rig.presentation()).toMatchObject(failure);
    await advance(4_999);
    expect(records).toHaveLength(before);
    await advance(1);
    expect(records.slice(before).map(({ hostId }) => hostId)).toEqual([
      "host-a",
    ]);
    expect(rig.presentation()).toMatchObject(failure);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    await rig.openCandidateAndWait(next);
    expect(rig.presentation()).toMatchObject({
      kind: "ready",
      targetHostId: "host-a",
    });
  });

  it("holds a connecting records-only candidate on a fenced pool, then safely installs the live ladder retry", async () => {
    vi.useFakeTimers();
    constructedHandles.length = 0;
    const info = vi.spyOn(appLogger, "info");
    const rig = await startAutomaticReturn(
      "return-fenced-connecting-replacement",
    );
    await rig.fencePoolAndWait();
    const transports = fakeDurableStreamTransports();
    const replacement = rig.candidateAt(rig.spy.sessions.length - 1);
    const connectingHandle = constructedHandles.at(-1);
    assertTestFixture(connectingHandle, "expected the records-only candidate");
    expect(connectingHandle.hostId).toBe("host-a");
    expect(replacement.session.statusClosed).toBe(false);
    rig.candidatePublishesRecords(replacement);
    await waitForWorkerOutcome(Promise.resolve(), replacement.worker);
    expect(connectingHandle.store.getState()).toMatchObject({
      snapshotLoaded: true,
      hostTransportStatus: "connecting",
    });
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    expect(rig.poolHandle.store.getState().poolTaskStatus).toBe("replace");
    expect(rig.presentation().kind).not.toBe("ready");

    const { session } = replacement;
    assertPoolTaskLanes(session, "expected the returning computer's lanes");
    act(() => session.status.onConnectionStatus("closed", null, null, null));
    await waitForWorkerOutcome(Promise.resolve(), replacement.worker);
    expect(replacement.session.statusClosed).toBe(true);
    expect(transports.records.at(-1)?.hostId).toBe("host-a");
    const retry = rig.candidateAt(replacement.index + 1);
    await rig.computerDiesAndWait(retry);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ delayMs: 5_000 }),
    );
    const beforeWake = transports.records.length;
    const nextCandidateIndex = rig.spy.sessions.length;
    await advance(4_999);
    expect(rig.spy.sessions).toHaveLength(nextCandidateIndex);
    expect(transports.records).toHaveLength(beforeWake);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(nextCandidateIndex + 1);
    expect(
      transports.records.slice(beforeWake).map(({ hostId }) => hostId),
    ).toEqual(["host-a"]);
    await rig.openCandidateAndWait(nextCandidateIndex);
    expect(rig.registry.peek(rig.epicId)?.hostId).toBe("host-a");
    expect(rig.presentation().kind).toBe("ready");
  });

  it("does not redial a candidate after a terminal task refusal on a fenced pool", async () => {
    vi.useFakeTimers();
    const rig = await startAutomaticReturn("return-fenced-terminal-refusal");
    await rig.fencePoolAndWait();
    const candidate = rig.candidateAt(rig.spy.sessions.length - 1);
    expect(candidate.session.stateClosed).toBe(false);
    const { records } = fakeDurableStreamTransports();
    const beforeRefusal = records.length;
    const { session } = candidate;
    assertPoolTaskLanes(session, "expected a live computer status lane");
    act(() =>
      session.status.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "FORBIDDEN",
            reason: "Task access revoked",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
        },
        null,
        null,
      ),
    );
    await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
    const denied = rig.registry.peek(rig.epicId);
    assertTestFixture(denied, "expected the denied candidate");
    expect(denied.hostId).toBe("host-a");
    expect(denied.store.getState().accessLost).toBe(true);
    await advance(15_000);
    expect(records).toHaveLength(beforeRefusal);
    expect(rig.registry.peek(rig.epicId)).toBe(denied);
  });

  it("keeps an explicit home takeover through a pending automatic retry wake", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await startAutomaticReturn(
      "return-explicit-takeover-pending-wake",
    );
    const artifactId = rig.documents[0].artifactId;

    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(15_000);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ delayMs: 5_000 }),
    );
    expect(rig.candidateAt(3).session.statusClosed).toBe(true);

    const manual = await rig.beginReturnAndWait({
      sessionIndex: 4,
      explicit: true,
    });
    // Keep the manual return pending through the automatic wake. A completed
    // install would itself retire the old watchdog.
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(5_000);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(manual.session.statusClosed).toBe(false);
    await rig.computerSeedsAndWait(manual, artifactId);
    expect(rig.servingHostId()).toBe("host-a");
  });

  it("counts the first cloud recovery at 80 seconds but not later cloud flaps", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-first-cloud-recovery-only-progress",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    const candidate = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: false,
    });
    const handle = constructedHandles.at(-1);
    assertTestFixture(handle, "expected a computer candidate");
    const { session } = candidate;
    assertPoolTaskLanes(session, "expected the computer lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(
        {
          ...poolStatusLaneSnapshot(candidate.epoch),
          cloudSyncStatus: "disconnected",
        },
        true,
      );
    });
    rig.candidatePublishesRecords(candidate);
    await rig.computerSeedsAndWait(candidate, artifactId);
    await rig.poolAnswersAndWait(artifactId);
    expect(
      documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
    ).toEqual([WAIT_RIG_BASE_TEXT]);
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      [`${WAIT_RIG_BASE_TEXT} w01`],
    );

    expect(handle.store.getState()).toMatchObject({
      snapshotLoaded: true,
      hasFreshCloudSyncStatus: true,
      cloudSyncStatus: "disconnected",
    });
    await advance(80_000);
    rig.computerCloudBack(candidate);
    await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
    expect(handle.store.getState().cloudSyncStatus).toBe("connected");
    await advance(10_000);
    expect(rig.spy.sessions).toHaveLength(3);
    await advance(50_000);
    rig.computerLosesCloud(candidate);
    await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
    await advance(10_000);
    rig.computerCloudBack(candidate);
    await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
    await advance(19_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("retries a loaded candidate that stops serving an open document and keeps the pool writable", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-document-stalls",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    const first = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeedsAndWait(first, artifactId);
    const lane = await rig.computerLane(first, artifactId);
    act(() => {
      lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await advance(89_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.presentation().kind).toBe("ready");
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({ epic: rig.epicId, blocker: "documents" }),
    );
    expect(info).toHaveBeenCalledWith(
      "[epic-return] ended",
      expect.objectContaining({
        epic: rig.epicId,
        attempt: 1,
        outcome: "retry",
        blocker: "documents",
      }),
    );
    await rig.poolAnswersAndWait(artifactId);
    rig.insert(artifactId, " w02");
    await rig.waitForPoolUpdates(artifactId, 2);
    expect(rig.poolTakes(artifactId)).toBe(1);
  });

  it("resets its stall window on position progress while another document remains behind", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-position-progress",
      2,
    );
    const [progressing, stalled] = rig.documents.map((doc) => doc.artifactId);
    for (const artifactId of [progressing, stalled]) {
      rig.insert(artifactId, " w01");
      await rig.waitForPoolUpdates(artifactId, 1);
      expect(rig.poolTakes(artifactId)).toBe(1);
    }
    const computer = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    for (const artifactId of [progressing, stalled])
      await rig.computerSeedsAndWait(computer, artifactId);
    for (const artifactId of [progressing, stalled])
      await rig.poolAnswersAndWait(artifactId);

    await advance(80_000);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await rig.computerTakesPoolSaveAndWait(computer, progressing);
    await advance(89_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("carries the pool-away clock through a candidate recovery", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-pool-clock-recycled",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    const candidate = await rig.beginReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeedsAndWait(candidate, artifactId);

    await advance(60_000);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await rig.computerDiesAndWait(candidate);
    expect(rig.spy.sessions).toHaveLength(4);
    const replacement = await rig.openCandidateAndWait(3);
    await rig.computerSeedsAndWait(replacement, artifactId);

    const waitingCall = info.mock.calls.find(
      ([message, fields]) =>
        message === "[epic-return] waiting" && fields.attempt === 2,
    );
    assertTestFixture(waitingCall, "expected the second return wait log");
    const observedPoolAwayMs: AppLogValue = waitingCall[1].poolAwayMs;
    if (typeof observedPoolAwayMs !== "number")
      throw new Error("expected a numeric pool-away duration");
    expect(observedPoolAwayMs).toBeGreaterThanOrEqual(55_000);
    expect(observedPoolAwayMs).toBeLessThan(90_000);
    const remainingPoolAwayMs = 90_000 - observedPoolAwayMs;
    expect(remainingPoolAwayMs).toBeGreaterThan(0);
    const computerLane = await rig.computerLane(replacement, artifactId);
    const firstCarryUpdate = computerLane.updates.length + 1;
    const carriedUpdate = rig.spy.waitForBodyUpdates(
      replacement.index,
      artifactId,
      firstCarryUpdate,
    );
    expect(
      documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
    ).toEqual([WAIT_RIG_BASE_TEXT]);

    await advance(remainingPoolAwayMs - 1);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    await advance(1);
    expect(rig.servingHostId()).toBe("host-a");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    await rig.computerSeedsAndWait(replacement, artifactId);
    await carriedUpdate;
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(rig.poolHandle);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
    const poolDelivery = rig.poolHandle.readBodyDelivery?.(artifactId);
    assertTestFixture(
      poolDelivery,
      "expected the retained pool delivery state",
    );
    expect(poolDelivery).toMatchObject({ owed: true, inFlight: true });
    const unsyncedBeforeAck = rig.registry
      .getUnsyncedEdits()
      .find((row) => row.epicId === rig.epicId);
    assertTestFixture(unsyncedBeforeAck, "expected the retained pool's row");
    expect(unsyncedBeforeAck.unsyncable).toBe(true);
    const retainedBuffersCleared = waitForRetainedBuffersToClear(rig);
    await rig.computerAcknowledgesBodyUpdates(
      replacement,
      artifactId,
      firstCarryUpdate - 1,
    );
    await waitForBodyProgressToClear(rig, artifactId);
    // The carry update is now in the computer's document. Re-advertise that
    // authoritative document so its state vector covers the target's local
    // room watermark as well as the body-delivery receipt.
    await rig.computerSeedsAndWait(replacement, artifactId);
    const target = rig.registry.peek(rig.epicId);
    assertTestFixture(target, "expected the live target handle");
    const targetDelivery = target.readBodyDelivery?.(artifactId);
    expect(targetDelivery).toMatchObject({ owed: false });
    const targetState = target.store.getState();
    expect(targetState.dirtyWatermarkStateVectorBase64).toBeNull();
    expect(targetState.unsyncedQueueSize).toBe(0);
    await retainedBuffersCleared;
    expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
      rig.poolHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    expect(
      documentParagraphs(artifactId, rig.doc(artifactId).computerDoc),
    ).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    expect(rig.servingHostId()).toBe("host-a");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
  });

  it("does not let a delayed retry touch a different selected computer", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithTwoLocalHostClients(
      "return-target-changes-to-another-computer",
      1,
      "host-b",
    );
    const { records } = fakeDurableStreamTransports();
    await rig.triggerReturn({ sessionIndex: 2, explicit: false });

    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    const secondCandidate = rig.candidateAt(3);
    expect(secondCandidate.session.statusClosed).toBe(true);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ delayMs: 5_000 }),
    );

    const beforeSwitch = records.length;
    const hostBCandidateReady = rig.spy.waitForSession(4);
    rig.computerGoesAway();
    rig.republishSelection();
    rig.selectComputer("host-b");
    const hostBCandidate = await hostBCandidateReady;
    expect(hostBCandidate.statusClosed).toBe(false);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(records.slice(beforeSwitch).map(({ hostId }) => hostId)).toEqual([
      "host-b",
    ]);

    await advance(5_000);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(hostBCandidate.statusClosed).toBe(false);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("keeps the pool serving after a retry until it answers the outstanding batch", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-unanswered-after-retry",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    const first = await rig.triggerReturn({ sessionIndex: 2, explicit: false });

    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    const replacement = await rig.openCandidateAndWait(3);
    await rig.computerSeedsAndWait(replacement, artifactId);
    await rig.computerTakesPoolSaveAndWait(replacement, artifactId);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.presentation().kind).toBe("ready");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);

    await rig.poolAnswersAndWait(artifactId);
    await rig.computerTakesPoolSaveAndWait(replacement, artifactId);
    await rig.computerSeedsAndWait(replacement, artifactId);
    expect(rig.servingHostId()).toBe("host-a");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    expect(first.session.statusClosed).toBe(true);
  });

  it("retries a stalled second document while the pool still owes the first document's acknowledgement", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-ack-a-does-not-hide-stalled-b",
      2,
    );
    const [firstDoc, stalledDoc] = rig.documents.map(
      (document) => document.artifactId,
    );
    for (const artifactId of [firstDoc, stalledDoc]) {
      rig.insert(artifactId, " w01");
      await rig.waitForPoolUpdates(artifactId, 1);
      expect(rig.poolTakes(artifactId)).toBe(1);
    }
    await rig.poolAnswersAndWait(stalledDoc);
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    for (const artifactId of [firstDoc, stalledDoc])
      await rig.computerSeedsAndWait(candidate, artifactId);
    const stalledLane = await rig.computerLane(candidate, stalledDoc);
    act(() => {
      stalledLane.callbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
    });

    await advance(89_999);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ epic: rig.epicId, reason: "stalled" }),
    );
  });

  it.each([
    { cycle: "held", continuity: "held" },
    { cycle: "fresh", continuity: null },
  ] as const)(
    "waits for both confirmed bodies during manual return from an away pool ($cycle cycle)",
    async ({ continuity }) => {
      vi.useFakeTimers();
      const rig = await openWaitRigWithLocalHostClient({
        name: "return-manual-pool-away-reconnecting",
        documentCount: 2,
        openDocumentCount: 2,
        newOnPoolCount: 0,
        deletedOnComputerCount: 0,
        withUnchangedParagraph: false,
        statesPositions: { pool: true, computer: true },
        withoutPositionCount: 0,
      });
      const [progressed, stalled] = rig.documents.map((doc) => doc.artifactId);
      for (const artifactId of [progressed, stalled]) {
        rig.insert(artifactId, " w01");
        await rig.waitForPoolUpdates(artifactId, 1);
        expect(rig.poolTakes(artifactId)).toBe(1);
      }

      const candidate = await rig.beginReturnAndWait({
        sessionIndex: 2,
        explicit: true,
      });
      const candidateHandle = constructedHandles.at(-1);
      assertTestFixture(candidateHandle, "expected the manual candidate");
      // One at a time: each wait runs its own async `act` under fake timers,
      // and two overlapping scopes leave React's act depth raised for every
      // later test in the worker.
      const bodyLanes: CapturedPoolBodyLane[] = [];
      for (const id of [progressed, stalled])
        bodyLanes.push(await rig.computerLane(candidate, id));
      for (const lane of bodyLanes) {
        act(() => lane.callbacks.onConnectionStatus("open", null, null, null));
      }
      for (const artifactId of [progressed, stalled]) {
        await rig.computerSeedsAndWait(candidate, artifactId);
      }
      for (const artifactId of [progressed, stalled])
        await rig.poolAnswersAndWait(artifactId);
      await rig.computerTakesPoolSaveAndWait(candidate, progressed);
      expect(rig.servingHostId()).toBe(POOL_HOST_ID);

      const candidateTransport = fakeDurableStreamTransports().records.findLast(
        (record) => record.hostId === "host-a",
      );
      assertTestFixture(
        candidateTransport,
        "expected the manual candidate transport",
      );
      candidateTransport.setReady(false);
      const poolLane = rig.poolLaneOf(stalled);
      act(() => {
        reportTaskContinuity(candidate.session, "reconnecting", continuity);
        for (const lane of bodyLanes) {
          lane.callbacks.onConnectionStatus(
            "reconnecting",
            null,
            null,
            continuity,
          );
        }
        poolLane.callbacks.onConnectionStatus("reconnecting", null, null, null);
      });
      setTaskLanes(rig, POOL_SESSION, "reconnecting");
      await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
      const stateWhileAway = candidateHandle.store.getState();
      expect(stateWhileAway).toMatchObject({
        hostTransportStatus: "reconnecting",
        permissionRole: continuity === "held" ? "owner" : null,
      });
      for (const lane of bodyLanes)
        expect(stateWhileAway.isArtifactBodyReconnecting(lane.artifactId)).toBe(
          true,
        );
      expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);

      if (continuity === "held") {
        // Mux can replay frames before it announces the resumed edge.
        await rig.computerTakesPoolSaveAndWait(candidate, stalled);
        expect(
          candidateHandle.store.getState().isArtifactBodyReconnecting(stalled),
        ).toBe(true);
        expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
        candidateTransport.setReady(true);
        act(() => reportTaskContinuity(candidate.session, "open", "continued"));
        await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
        expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
        for (const lane of bodyLanes) {
          act(() =>
            lane.callbacks.onConnectionStatus("open", null, null, "continued"),
          );
          await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
          if (lane.artifactId === progressed)
            expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
        }
        expect(candidate.session.bodyLanes).toEqual(bodyLanes);
      } else {
        candidateTransport.setReady(true);
        act(() => {
          reportTaskContinuity(candidate.session, "open", null);
          for (const lane of bodyLanes)
            lane.callbacks.onConnectionStatus("open", null, null, null);
        });
        await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
        expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
        openTaskLanes(
          candidate.session,
          candidate.epoch,
          [progressed, stalled],
          [],
        );
        await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
        for (const lane of bodyLanes)
          await rig.computerSeedsAndWait(candidate, lane.artifactId);
        expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
        await rig.computerTakesPoolSaveAndWait(candidate, stalled);
      }
      expect(rig.registry.peek(rig.epicId)).toBe(candidateHandle);
      expect(candidateHandle.store.getState().hostTransportStatus).toBe("open");
      expect(rig.spy.sessions).toHaveLength(3);
      for (const artifactId of [progressed, stalled]) {
        expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
        expectTypedWordsOnce(rig, artifactId);
      }
    },
  );

  it("keeps manual return outside the local automatic retry watchdog", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-manual-no-watchdog",
      1,
    );
    const candidate = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: true,
    });
    setTaskLanes(rig, candidate.index, "reconnecting");
    setTaskLanes(rig, candidate.index, "open");
    await advance(90_000);

    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("keeps the pool serving when the last document closes during a disconnected local automatic return", async () => {
    vi.useFakeTimers();
    constructedHandles.length = 0;
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-empty-documents-target-disconnected",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    const candidateHandle = constructedHandles.at(-1);
    assertTestFixture(candidateHandle, "expected the return candidate handle");
    expect(candidateHandle.hostId).toBe("host-a");
    const candidateTransport = fakeDurableStreamTransports().records.findLast(
      (record) => record.hostId === "host-a",
    );
    assertTestFixture(
      candidateTransport,
      "expected the local automatic candidate transport",
    );
    const candidateBodyLane = await rig.computerLane(candidate, artifactId);
    act(() =>
      candidateBodyLane.callbacks.onConnectionStatus("open", null, null, null),
    );
    expect(candidateHandle.store.getState().permissionRole).toBe("owner");
    info.mockClear();
    await rig.computerSeedsAndWaitWithInterruption(
      candidate,
      artifactId,
      () => {
        candidateTransport.setReady(false);
        reportTaskContinuity(candidate.session, "reconnecting", "held");
        candidateBodyLane.callbacks.onConnectionStatus(
          "reconnecting",
          null,
          null,
          "held",
        );
      },
    );
    expect(candidateTransport.wsStreamClient.isReady()).toBe(false);
    expect(candidateHandle.store.getState()).toMatchObject({
      hostTransportStatus: "reconnecting",
      permissionRole: "owner",
    });
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "target-transport",
      }),
    );

    await rig.closeDocument(artifactId);
    const poolMountedBodyIds = rig.poolHandle.mountedBodyIds;
    assertTestFixture(poolMountedBodyIds, "expected mounted pool body ids");
    expect(poolMountedBodyIds()).not.toContain(artifactId);
    const undeliveredBodyIds = rig.poolHandle.undeliveredBodyIds;
    assertTestFixture(undeliveredBodyIds, "expected undelivered body tracking");
    expect(undeliveredBodyIds()).toEqual([]);
    await advance(0);

    expect(candidateHandle.store.getState()).toMatchObject({
      hostTransportStatus: "reconnecting",
      permissionRole: "owner",
    });
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);

    const candidateInstalled = new Promise<void>((resolve) => {
      let unsubscribe = (): void => undefined;
      unsubscribe = rig.registry.subscribe(() => {
        if (rig.registry.peek(rig.epicId) !== candidateHandle) return;
        unsubscribe();
        resolve();
      });
    });
    candidateTransport.setReady(true);
    act(() => {
      reportTaskContinuity(candidate.session, "open", "continued");
      if (!candidateBodyLane.closed)
        candidateBodyLane.callbacks.onConnectionStatus(
          "open",
          null,
          null,
          "continued",
        );
    });
    await waitForWorkerOutcome(candidateInstalled, candidate.worker);
    expect(rig.registry.peek(rig.epicId)).toBe(candidateHandle);
    expect(rig.spy.sessions).toHaveLength(3);
  });

  it("counts only time with joined task proof toward the local pool-away budget", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-pool-away-local-rejoin",
      1,
    );
    const { artifactId } = rig.documents[0];
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    setTaskLanes(rig, POOL_SESSION, "reconnecting");
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeedsAndWait(candidate, artifactId);

    await advance(50_000);
    setTaskLanes(rig, candidate.index, "reconnecting");
    await advance(10_000);
    setTaskLanes(rig, candidate.index, "open");
    assertPoolTaskLanes(candidate.session, "expected the returning task lanes");
    act(() => {
      candidate.session.status?.onSnapshot(
        poolStatusLaneSnapshot(candidate.epoch),
        true,
      );
    });
    await advance(10_000);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "snapshot",
        poolAwayMs: 50_000,
      }),
    );
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);

    openTaskLanes(candidate.session, candidate.epoch, [artifactId], []);
    await waitForWorkerOutcome(Promise.resolve(), candidate.worker);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "pool-away",
        poolAwayMs: 50_000,
      }),
    );
    await advance(5_000);
    setTaskLanes(rig, candidate.index, "reconnecting");
    expect(info).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({
        epic: rig.epicId,
        blocker: "target-transport",
        poolAwayMs: 55_000,
      }),
    );
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("does not swap to a disconnected local candidate when the pool-away budget expires", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-pool-away-local-disconnected",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    const poolLane = rig.poolLaneOf(artifactId);
    act(() => {
      poolLane.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeedsAndWait(candidate, artifactId);
    const candidateTransport = fakeDurableStreamTransports().records.findLast(
      (record) => record.hostId === "host-a",
    );
    assertTestFixture(
      candidateTransport,
      "expected the local candidate transport",
    );
    await advance(89_999);
    vi.setSystemTime(Date.now() + 1);
    candidateTransport.setReady(false);
    setTaskLanes(rig, candidate.index, "reconnecting");
    expect(candidateTransport.wsStreamClient.isReady()).toBe(false);

    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    expect(rig.presentation().kind).toBe("ready");
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      [`${WAIT_RIG_BASE_TEXT} w01`],
    );
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
  });

  it("retries the target watchdog while the local candidate and cloud are both away", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-both-away-watchdog",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    const poolLane = rig.poolLaneOf(artifactId);
    act(() => {
      poolLane.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    const candidate = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    await rig.computerSeedsAndWait(candidate, artifactId);
    setTaskLanes(rig, candidate.index, "reconnecting");
    const transports = fakeDurableStreamTransports();
    const candidateTransport = transports.records.findLast(
      (record) => record.hostId === "host-a",
    );
    assertTestFixture(
      candidateTransport,
      "expected the local candidate transport",
    );
    candidateTransport.setReady(false);
    expect(candidateTransport.wsStreamClient.isReady()).toBe(false);
    await advance(90_000);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("keeps serving the pool when a retried candidate serves an old document protocol", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-too-old-after-retry",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    await rig.poolAnswersAndWait(artifactId);

    await rig.triggerReturn({ sessionIndex: 2, explicit: false });
    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    const replacement = await rig.openCandidateAndWait(3);
    const retryLog = vi.spyOn(appLogger, "info");
    await rig.computerSeedsAtMinor(replacement, artifactId, 1);
    await advance(90_000);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.presentation().kind).toBe("ready");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);

    await rig.computerSeedsAtMinor(replacement, artifactId, 5);
    await rig.computerTakesPoolSaveAndWait(replacement, artifactId);
    await rig.computerSeedsAndWait(replacement, artifactId);
    expect(rig.servingHostId()).toBe("host-a");
    expect(rig.shown(artifactId)).toEqual([`${WAIT_RIG_BASE_TEXT} w01`]);
    expect(retryLog).toHaveBeenCalledWith(
      "[epic-return] waiting",
      expect.objectContaining({ epic: rig.epicId, blocker: "too-old" }),
    );
  });

  it("fires one retry ladder per candidate at the scheduled delay", async () => {
    vi.useFakeTimers();
    const rig = await startAutomaticReturn("return-one-ladder");

    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(14_999);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(4_999);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });
});
