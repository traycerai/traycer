import { waitFor } from "@testing-library/react";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import * as stageModule from "@/stores/epics/open-epic/runtime/worker/stage-body-carries";

let restore: (() => void) | undefined;
let timeouts: CapturedTimeouts;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
  timeouts = captureTimeouts([5_000], "store.ts");
});
afterEach(() => {
  timeouts.restore();
  restore?.();
  vi.restoreAllMocks();
});

it("retries placement when discovery adds a second retained source", async () => {
  const name = "second-source-discovery";
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base"],
    minors: { computer: 5, pool: 5 },
    staysOnComputer: false,
  });
  const { artifactId } = rig;
  const firstSource = registry.peek(epicId);
  assertTestFixture(firstSource, "expected original pool");
  const firstWorker = rig.transportSpy.workers[1];
  assertTestFixture(firstWorker, "expected original pool worker");
  await rig.type(edits.append(0, "first"));
  await rig.poolAnswers(undefined, undefined);
  expect(firstSource.readAcknowledgedBodyCarry?.(artifactId)).toMatchObject([
    { publishedSeq: null },
  ]);
  rig.closeTile();
  const readCarry = (
    message: unknown,
    requestedArtifact: string | undefined,
  ) => {
    if (typeof message !== "object" || message === null || !("call" in message))
      return false;
    const call = message.call;
    if (
      typeof call !== "object" ||
      call === null ||
      !("kind" in call) ||
      call.kind !== "body/read-carry" ||
      !("request" in call)
    )
      return false;
    const request = call.request;
    return (
      typeof request === "object" &&
      request !== null &&
      ("artifactId" in request ? request.artifactId : undefined) ===
        requestedArtifact
    );
  };
  const firstCapture = vi.fn();
  const releaseFirst = firstWorker.holdMainFramesFrom((frame) => {
    if (!readCarry(frame, artifactId)) return false;
    firstCapture();
    return true;
  });
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: ["base"], position: undefined });
  await waitFor(() => expect(timeouts.pending(5_000), "proof timer").toBe(1));
  timeouts.fire(5_000);
  await waitFor(() =>
    expect(firstCapture, "first capture").toHaveBeenCalledOnce(),
  );
  await rig.openTile();
  const secondSource = registry.peek(epicId);
  assertTestFixture(secondSource, "expected the computer");
  await rig.type(edits.append(0, "second"));
  expect(secondSource.readAcknowledgedBodyCarry?.(artifactId)).toMatchObject([
    { publishedSeq: null },
  ]);
  expect(secondSource.readOwedBodyCuts?.(artifactId)).toEqual([]);
  rig.closeTile();

  const secondWorker = rig.transportSpy.workers[2];
  assertTestFixture(secondWorker, "expected the computer worker");
  const secondScan = vi.fn();
  const releaseSecond = secondWorker.holdMainFramesFrom((frame) => {
    if (!readCarry(frame, undefined)) return false;
    secondScan();
    return true;
  });
  firstWorker.setDelivery("queued");
  releaseFirst();
  const candidateCapture = vi.fn();
  const releaseCandidate = firstWorker.holdMainFramesFrom((frame) => {
    if (!readCarry(frame, artifactId)) return false;
    candidateCapture();
    return true;
  });
  await rig.secondPoolSeeds(["base"], undefined);
  const winner = registry.peek(epicId);
  await waitFor(() => expect(timeouts.pending(5_000), "proof timer").toBe(1));
  timeouts.fire(5_000);
  await waitFor(() =>
    expect(candidateCapture, "candidate capture").toHaveBeenCalledOnce(),
  );
  expect(secondScan).toHaveBeenCalledOnce();
  const stage = vi.spyOn(stageModule, "stageBodyCarries");
  releaseSecond();
  await rig.send();
  releaseCandidate();
  await rig.send();
  await waitFor(() => expect(timeouts.pending(5_000), "proof timer").toBe(1));
  timeouts.fire(5_000);
  await rig.send();
  await waitFor(() => expect(rig.computerWriteUpdates()).toHaveLength(1));
  await rig.answerCurrentServer();
  expect(rig.computerSaved()).toEqual(["base first", "base second"]);
  await waitFor(() =>
    expect(registry.bodyProgressForTests(epicId, artifactId)).toBeNull(),
  );
  expect(registry.peek(epicId)).toBe(winner);
  expect(registry.bodyCarrySources(epicId)).toEqual([]);
  expect(stage).toHaveBeenCalled();
});
