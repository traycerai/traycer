import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";

const BASE = "published words";
const CURRENT_MINORS = { pool: 5, computer: 5 };
let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

function nextName(): string {
  serial += 1;
  return `shared-history-${String(serial)}`;
}

it.each([
  {
    label: "an acknowledged insertion",
    paragraphs: [BASE],
    confirmed: edits.append(0, "confirmed"),
    tail: edits.append(0, "tail"),
    expected: [`${BASE} confirmed tail`],
  },
  {
    label: "an acknowledged delete-only update",
    paragraphs: [`${BASE} remove-me`],
    confirmed: edits.remove(0, "remove-me"),
    tail: edits.append(0, "tail"),
    expected: [`${BASE} tail`],
  },
])(
  "uses shared Yjs history from a fresh GUID and epoch for $label",
  async ({ paragraphs, confirmed, tail, expected }) => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs,
      minors: CURRENT_MINORS,
      staysOnComputer: true,
    });
    await rig.type(confirmed);
    await rig.sameComputerAnswers();
    expect(Array.from(rig.confirmedSourceUpdate())).not.toHaveLength(0);
    rig.sameComputerAway();
    await rig.type(tail);

    // The returning lane has a new GUID and epoch but is seeded from the
    // original Yjs item IDs, before the acknowledged update.
    await rig.sameComputerReturns(paragraphs, "new", "seed-only", false);

    const waiting = rig.snapshot();
    expect(waiting).toMatchObject({
      unsynced: true,
      computerWrites: 1,
    });
    expect(waiting.carrySources).toBeGreaterThan(0);
    const writes = rig.computerWriteUpdates();
    expect(writes).toHaveLength(1);
    const sourceChanges = Y.decodeUpdate(rig.confirmedSourceUpdate());
    const offeredChanges = Y.decodeUpdate(writes[0]);
    const offeredIds = new Set(
      offeredChanges.structs.map(
        ({ id }) => `${String(id.client)}:${String(id.clock)}`,
      ),
    );
    for (const { id } of sourceChanges.structs) {
      expect(offeredIds).toContain(`${String(id.client)}:${String(id.clock)}`);
    }
    for (const [client, ranges] of sourceChanges.ds.clients) {
      const offeredRanges = offeredChanges.ds.clients.get(client) ?? [];
      for (const range of ranges) {
        expect(
          offeredRanges.some(
            (offered) =>
              offered.clock <= range.clock &&
              offered.clock + offered.len >= range.clock + range.len,
          ),
        ).toBe(true);
      }
    }

    const olderSeed = new Y.Doc();
    try {
      Y.applyUpdate(olderSeed, rig.computerSeedUpdate());
      Y.applyUpdate(olderSeed, writes[0]);
      expect(
        paragraphTexts(
          olderSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual(expected);
      expect(olderSeed.store.pendingStructs).toBeNull();
      expect(olderSeed.store.pendingDs).toBeNull();
    } finally {
      olderSeed.destroy();
    }

    await rig.computerReplayLastWriteAndAcknowledge();
    const replayed = rig.computerWriteUpdates();
    expect(replayed).toHaveLength(1);
    expect(rig.successorAcknowledgementCount()).toBe(1);

    const saved = rig.snapshot();
    expect(saved).toMatchObject({
      shown: expected,
      computer: expected,
      held: null,
      unsynced: false,
      computerWrites: 1,
      carrySources: 0,
    });
  },
);

it("carries dependent held edits natively across an intervening peer update", async () => {
  const name = nextName();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["base", "tail"],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  const source = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  const target = source?.getDisplayedBodyTarget?.(rig.artifactId);
  const pool = rig.transportSpy.workers.at(1);
  if (!source || !target || !pool)
    throw new Error("expected the mounted pool body");

  const fragmentName = artifactBodyFragmentName(rig.artifactId);
  const native = new Y.Doc();
  onTestFinished(() => native.destroy());
  Y.applyUpdate(native, rig.poolSavedUpdate());
  const base = Y.encodeStateVector(native);
  edits.append(1, "remote")(native.getXmlFragment(fragmentName));
  const remote = Y.encodeStateAsUpdate(native, base);
  edits.append(0, "peer")(native.getXmlFragment(fragmentName));
  const seed = Y.encodeStateAsUpdate(native);

  await rig.poolLeaves();
  let heldSequence: number | undefined;
  const release = pool.holdMainFramesFrom((frame) => {
    if (
      !isMainToWorkerFrame(frame) ||
      frame.frame !== "call" ||
      frame.call.kind !== "body/update"
    )
      return false;
    const request = frame.call.request;
    if (
      request.docKey !== rig.artifactId ||
      request.docGuid !== target.docGuid ||
      request.attachment !== target.attachment
    )
      return false;
    heldSequence = request.localSequence;
    return true;
  });
  onTestFinished(release);
  await rig.computerSeeds({
    paragraphs: ["base peer", "tail remote"],
    position: 73,
    makeBody: makeBodyFromUpdate(seed),
    beforeSeed: async (lane) => {
      expect(rig.snapshot().held).not.toBeNull();
      await rig.type(edits.append(0, "X"));
      // Y depends on X and the peer frame, so X's endpoint cannot be
      // collapsed with Y's starting snapshot.
      expect(heldSequence).toBe(1);
      source.body.applyDocUpdate(
        rig.artifactId,
        remote,
        target.docGuid,
        target.attachment,
      );
      await rig.type(edits.append(0, "Y"));
      rig.typeWithoutSending((root) => {
        if (!root.doc) throw new Error("expected the held editor");
        expect(paragraphTexts(root)).toEqual(["base X Y", "tail remote"]);
        Y.applyUpdate(native, Y.encodeStateAsUpdate(root.doc));
      });
      return lane;
    },
  });
  await rig.drive();
  release();
  await rig.reaches({
    text: paragraphTexts(native.getXmlFragment(fragmentName)),
    order: "exact",
  });
  const saved = new Y.Doc();
  onTestFinished(() => saved.destroy());
  Y.applyUpdate(saved, rig.computerSavedUpdate());
  expect(Y.equalSnapshots(Y.snapshot(saved), Y.snapshot(native))).toBe(true);
  expect(rig.snapshot()).toMatchObject({
    computerWrites: 1,
    unsynced: false,
    held: null,
    carrySources: 0,
  });
});
