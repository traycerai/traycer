import { afterEach, beforeEach, expect, it } from "vitest";
import { waitFor } from "@testing-library/react";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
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
  await rig.poolAnswers(9, undefined);
  await rig.poolLeaves();
  rig.typeWithoutSending(edits.append(0, "outgoing edit"));
  await rig.computerSeeds({ paragraphs: ["saved"], position: 10 });
  const held = __getOpenEpicRegistryForTests().heldArtifactBody(
    "epic-terminal-body-retry-witness",
    rig.artifactId,
  );
  assertTestFixture(held, "expected outgoing body to remain held");
  expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);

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
  expect(held.source.mountedBodyIds?.()).toContain(rig.artifactId);
}, 20_000);
