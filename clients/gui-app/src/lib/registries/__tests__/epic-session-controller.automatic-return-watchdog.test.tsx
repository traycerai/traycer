/** Automatic pool return retries when its target stops making progress. */
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import {
  documentParagraphs,
  openTaskLanes,
  WAIT_RIG_BASE_TEXT,
  useWaitRigHooks,
  type WaitRig,
  type WaitRigComputer,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  expectTypedWordsOnce,
  openAllOnPoolWithLocalHostClient,
} from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { appLogger } from "@/lib/logger";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

const COMPUTER = "host-a";

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function waitForBodyProgressToClear(
  rig: WaitRig,
  artifactId: string,
): Promise<void> {
  const hasProgress = (): boolean =>
    rig.registry.bodyProgressForTests(rig.epicId, artifactId) !== null;
  if (!hasProgress()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = rig.registry.subscribe(() => {
      if (hasProgress()) return;
      unsubscribe();
      resolve();
    });
  });
}

function transitionCandidate(
  candidate: WaitRigComputer,
  status: "reconnecting" | "open",
): void {
  assertPoolTaskLanes(candidate.session, "expected candidate task lanes");
  candidate.session.status.onConnectionStatus(status, null, null, null);
  candidate.session.state.onConnectionStatus(status, null, null, null);
}

async function automaticReturn(name: string): Promise<{
  rig: WaitRig;
  candidate: WaitRigComputer;
}> {
  const rig = await openAllOnPoolWithLocalHostClient(name, 1);
  const candidate = await rig.triggerReturn({
    sessionIndex: 2,
    explicit: false,
  });
  return { rig, candidate };
}

describe("bounded automatic return retries", () => {
  useWaitRigHooks();

  it("retries a local candidate on its own reconnecting-to-open edge", async () => {
    vi.useFakeTimers();
    const { rig, candidate } = await automaticReturn(
      "return-transport-recovery",
    );
    const before = rig.spy.sessions.length;

    await act(async () => {
      transitionCandidate(candidate, "reconnecting");
      transitionCandidate(candidate, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(before + 1);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("keeps the candidate through an unrelated lane's shared host transport recovery", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-local-target-recovery",
      1,
    );
    const transports = fakeDurableStreamTransports();
    transports.setNextReady(COMPUTER, false);
    const candidate = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: false,
    });
    assertPoolTaskLanes(candidate.session, "expected candidate task callbacks");
    const candidateStatus = candidate.session.status;
    const candidateState = candidate.session.state;
    const targetTransport = transports.records.findLast(
      (record) => record.hostId === COMPUTER,
    );
    assertTestFixture(
      targetTransport,
      "expected the local target stream client shared by its lanes",
    );
    expect(targetTransport.wsStreamClient.isReady()).toBe(false);
    const initial = useSelectionAuthorityStore.getState();
    expect(initial.targetHostId).toBeNull();
    expect(initial.servingPeer).toEqual({ kind: "computer", hostId: COMPUTER });
    expect(candidate.session.bodyLanes).toHaveLength(0);
    expect(candidate.session.statusClosed).toBe(false);
    expect(candidate.session.stateClosed).toBe(false);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await act(async () => {
      targetTransport.recoverAvailability("reconnect");
      await vi.advanceTimersByTimeAsync(0);
    });

    const recovered = useSelectionAuthorityStore.getState();
    expect(recovered.targetHostId).toBe(initial.targetHostId);
    expect(recovered.servingPeer).toEqual(initial.servingPeer);
    expect(targetTransport.wsStreamClient.isReady()).toBe(true);
    expect(rig.spy.sessions).toHaveLength(3);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(candidate.session.bodyLanes).toHaveLength(0);
    expect(candidate.session.status).toBe(candidateStatus);
    expect(candidate.session.state).toBe(candidateState);
    expect(candidate.session.statusClosed).toBe(false);
    expect(candidate.session.stateClosed).toBe(false);
  });

  it("keeps the attempt-start snapshot deadline when transport becomes ready at 14 seconds", async () => {
    vi.useFakeTimers();
    const { rig, candidate } = await automaticReturn(
      "return-absolute-snapshot-deadline",
    );

    await advance(14_000);
    await act(async () => {
      transitionCandidate(candidate, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(3);

    await advance(999);
    expect(rig.spy.sessions).toHaveLength(3);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(4);
  });

  it("uses the 0, 5, 15, and capped 30 second retry ladder across local flaps", async () => {
    vi.useFakeTimers();
    const { rig, candidate: first } = await automaticReturn(
      "return-local-flap-ladder",
    );

    await act(async () => {
      transitionCandidate(first, "reconnecting");
      transitionCandidate(first, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(4);

    const second = rig.candidateAt(3);
    await act(async () => {
      transitionCandidate(second, "reconnecting");
      transitionCandidate(second, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(4_999);
    expect(rig.spy.sessions).toHaveLength(4);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(5);

    const third = rig.candidateAt(4);
    await act(async () => {
      transitionCandidate(third, "reconnecting");
      transitionCandidate(third, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(14_999);
    expect(rig.spy.sessions).toHaveLength(5);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(6);

    const fourth = rig.candidateAt(5);
    await act(async () => {
      transitionCandidate(fourth, "reconnecting");
      transitionCandidate(fourth, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(29_999);
    expect(rig.spy.sessions).toHaveLength(6);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(7);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("keeps the next ladder rung across a selection flap to pool and back", async () => {
    vi.useFakeTimers();
    const { rig, candidate: first } = await automaticReturn(
      "return-selection-flap-keeps-ladder",
    );

    await rig.computerDiesAndWait(first);
    expect(rig.spy.sessions).toHaveLength(4);

    rig.computerGoesAway();
    rig.republishSelection();
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    rig.computerComesBack();
    expect(rig.spy.sessions).toHaveLength(5);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);

    const second = rig.candidateAt(4);
    await rig.computerDiesAndWait(second);
    await advance(4_999);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(6);
    await advance(5_000);
    expect(rig.spy.sessions).toHaveLength(6);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });

  it("keeps a pending 30 second redial delay across a selection flap", async () => {
    vi.useFakeTimers();
    const { rig, candidate: first } = await automaticReturn(
      "return-selection-flap-preserves-thirty-second-delay",
    );
    await act(async () => {
      transitionCandidate(first, "reconnecting");
      transitionCandidate(first, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    const second = rig.candidateAt(3);
    await act(async () => {
      transitionCandidate(second, "reconnecting");
      transitionCandidate(second, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(5_000);
    const third = rig.candidateAt(4);
    await act(async () => {
      transitionCandidate(third, "reconnecting");
      transitionCandidate(third, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(15_000);
    const fourth = rig.candidateAt(5);
    await act(async () => {
      transitionCandidate(fourth, "reconnecting");
      transitionCandidate(fourth, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(6);

    rig.computerGoesAway();
    rig.republishSelection();
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    rig.computerComesBack();
    expect(rig.spy.sessions).toHaveLength(6);

    await advance(29_999);
    expect(rig.spy.sessions).toHaveLength(6);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(7);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("gives a replacement candidate its own snapshot deadline after a same-target flap", async () => {
    vi.useFakeTimers();
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-replacement-snapshot-window",
      1,
    );
    const artifactId = rig.documents[0].artifactId;
    const first = await rig.beginReturnAndWait({
      sessionIndex: 2,
      explicit: false,
    });
    expect(first.session.statusClosed).toBe(false);
    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);

    await advance(5_000);
    rig.computerGoesAway();
    rig.republishSelection();
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    rig.computerComesBack();
    expect(rig.spy.sessions).toHaveLength(4);
    const replacement = rig.candidateAt(3);
    expect(replacement.session.statusClosed).toBe(false);

    await advance(14_999);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    await advance(1);
    expect(rig.spy.sessions).toHaveLength(5);
    expect(replacement.session.statusClosed).toBe(true);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
  });

  it("preserves a delayed redial through a fenced pool selection flap", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const rig = await openAllOnPoolWithLocalHostClient(
      "return-fenced-pool-keeps-redial",
      1,
    );
    const first = await rig.triggerReturn({
      sessionIndex: 2,
      explicit: false,
    });
    await act(async () => {
      transitionCandidate(first, "reconnecting");
      transitionCandidate(first, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(4);
    const second = rig.candidateAt(3);
    await act(async () => {
      transitionCandidate(second, "reconnecting");
      transitionCandidate(second, "open");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(rig.spy.sessions).toHaveLength(4);

    await rig.fencePoolAndWait();
    expect(rig.presentation().kind).not.toBe("ready");
    const { records } = fakeDurableStreamTransports();
    const openedHosts = () => records.map(({ hostId }) => hostId);
    const beforeFlap = [COMPUTER, POOL_HOST_ID, COMPUTER, COMPUTER];
    expect(openedHosts()).toEqual(beforeFlap);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ attempt: 2, delayMs: 5_000 }),
    );

    rig.computerGoesAway();
    rig.republishSelection();
    const withPoolReplacement = [...beforeFlap, POOL_HOST_ID];
    expect(openedHosts()).toEqual(withPoolReplacement);
    const replacementPool = await rig.poolReplacesAndWait(4);
    expect(replacementPool).not.toBe(rig.poolHandle);
    expect(replacementPool.hostId).toBe(POOL_HOST_ID);

    rig.computerComesBack();
    await advance(4_999);
    expect(openedHosts()).toEqual(withPoolReplacement);
    expect(rig.registry.peek(rig.epicId)).toBe(replacementPool);
    await advance(1);
    expect(openedHosts()).toEqual([...withPoolReplacement, COMPUTER]);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] started",
      expect.objectContaining({ attempt: 3 }),
    );
    expect(rig.registry.peek(rig.epicId)).toBe(replacementPool);
  });

  it("retries a candidate that never publishes a snapshot after 15 seconds", async () => {
    vi.useFakeTimers();
    const info = vi.spyOn(appLogger, "info");
    const { rig } = await automaticReturn("return-no-snapshot");

    await advance(14_999);
    expect(rig.spy.sessions).toHaveLength(3);
    await advance(1);

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(info).toHaveBeenCalledWith(
      "[epic-return] retrying",
      expect.objectContaining({ epic: rig.epicId, reason: "stalled" }),
    );
  });

  it("keeps the pool serving and writable while a candidate stalls", async () => {
    vi.useFakeTimers();
    const { rig } = await automaticReturn("return-stalled-writable");
    const artifactId = rig.documents[0].artifactId;

    rig.insert(artifactId, " w01");
    await rig.waitForPoolUpdates(artifactId, 1);
    expect(rig.poolTakes(artifactId)).toBe(1);
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      [`${WAIT_RIG_BASE_TEXT} w01`],
    );
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.presentation().kind).toBe("ready");

    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.poolTakes(artifactId)).toBe(0);
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      [`${WAIT_RIG_BASE_TEXT} w01`],
    );

    await rig.poolAnswersAndWait(artifactId);
    rig.insert(artifactId, " w02");
    await rig.waitForPoolUpdates(artifactId, 2);
    expect(rig.poolTakes(artifactId)).toBe(1);
    expect(documentParagraphs(artifactId, rig.doc(artifactId).poolDoc)).toEqual(
      [`${WAIT_RIG_BASE_TEXT} w01 w02`],
    );

    const replacement = await rig.openCandidateAndWait(3);
    await rig.computerSeedsAndWait(replacement, artifactId);
    await rig.poolAnswersAndWait(artifactId);
    await rig.computerTakesPoolSaveAndWait(replacement, artifactId);
    expect(rig.servingHostId()).toBe(COMPUTER);
    await rig.computerSeedsAndWait(replacement, artifactId);
    expectTypedWordsOnce(rig, artifactId);
    await waitForBodyProgressToClear(rig, artifactId);
    expect(
      rig.registry.bodyProgressForTests(rig.epicId, artifactId),
    ).toBeNull();
    expect(rig.hasUnsyncedEdits()).toBe(false);
  });

  it("ignores late connection and task-snapshot events from a disposed candidate", async () => {
    vi.useFakeTimers();
    const { rig, candidate } = await automaticReturn("return-late-event");
    await advance(15_000);
    expect(rig.spy.sessions).toHaveLength(4);
    expect(candidate.session.statusClosed).toBe(true);

    act(() => {
      transitionCandidate(candidate, "open");
    });
    openTaskLanes(
      candidate.session,
      candidate.epoch,
      rig.documents.map((document) => document.artifactId),
      [],
    );

    expect(rig.spy.sessions).toHaveLength(4);
    expect(rig.servingHostId()).toBe(POOL_HOST_ID);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.poolHandle);
  });
});
