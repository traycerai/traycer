import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { waitFor } from "@testing-library/react";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

let restore: (() => void) | null = null;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  restore = null;
});

it("retries a terminally unavailable successor body while the outgoing editor remains mounted", async () => {
  const rig = await openReleaseRig({
    name: "terminal-body-retry-witness",
    paragraphs: ["saved"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.type(edits.append(0, "pool edit"));
  await rig.poolAnswers(72, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "outgoing edit"));
  await rig.computerSeeds({ paragraphs: ["saved pool edit"], position: 71 });
  const held = __getOpenEpicRegistryForTests().heldArtifactBody(
    "epic-terminal-body-retry-witness",
    rig.artifactId,
  );
  assertTestFixture(held, "expected outgoing body to remain held");
  const handoff = registerRecordingBodyEditorHandoff(
    held.source,
    rig.artifactId,
    () => true,
  );
  onTestFinished(() => handoff.unregister());
  const owed = held.source.readOwedBodyCuts?.(rig.artifactId)[0];
  assertTestFixture(owed, "expected the outgoing edit to be owed");

  const lanes = () =>
    rig
      .computerBodyLanes()
      .filter((lane) => lane.artifactId === rig.artifactId);
  await waitFor(() => expect(lanes().length).toBeGreaterThan(0));
  const preRefusalCount = lanes().length;
  const demanded = lanes().at(-1);
  assertTestFixture(demanded, "expected successor demanded body lane");
  const refusal = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch: demanded.authorityEpoch,
    artifactId: rig.artifactId,
    code: "bodyUnavailable",
    reason: "synthetic refusal",
    terminal: true,
  });
  if (refusal.kind !== "unavailable")
    throw new Error("expected unavailable frame");
  demanded.callbacks.onUnavailable(refusal);

  await waitFor(() => expect(lanes()).toHaveLength(preRefusalCount + 1));
  const afterFirst = lanes().length;
  expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);
  const reopened = lanes().at(-1);
  assertTestFixture(reopened, "expected reopened successor body lane");
  await rig.computerComesBack(71, false);
  expect(owed.isOwed()).toBe(true);
  expect(handoff.installed()).toBeNull();
  reopened.callbacks.onUnavailable(refusal);
  await rig.flushComputerWorker();
  expect(lanes().length).toBe(afterFirst);

  await rig.reconnectComputerControl();
  await waitFor(() => expect(lanes()).toHaveLength(afterFirst + 1));
  const afterReconnect = lanes().at(-1);
  assertTestFixture(
    afterReconnect,
    "expected a body lane after control reconnect",
  );
  afterReconnect.callbacks.onUnavailable(refusal);
  await waitFor(() => expect(lanes()).toHaveLength(afterFirst + 2));
  // The control session can also reconnect while its automatic body lane is open.
  const beforeControlEdge = lanes().at(-1);
  assertTestFixture(beforeControlEdge, "expected the second reopened body");
  await rig.reconnectComputerControl();
  expect(lanes()).toHaveLength(afterFirst + 2);
  beforeControlEdge.callbacks.onUnavailable(refusal);
  await waitFor(() => expect(lanes()).toHaveLength(afterFirst + 3));
  expect(owed.isOwed()).toBe(true);
  await rig.computerComesBack(72, true);
  await rig.reaches({
    text: ["saved pool edit outgoing edit"],
    order: "exact",
  });
  expect(owed.isOwed()).toBe(false);
  expect(handoff.installed()).not.toBeNull();
  expect(rig.snapshot().computerWrites).toBe(1);
}, 20_000);
