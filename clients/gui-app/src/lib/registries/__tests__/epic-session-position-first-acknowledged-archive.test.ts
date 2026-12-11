import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  makeBodyFromUpdate,
  openReleaseRig,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { AcknowledgedBodyCutReader } from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import type { RendererBodyBasis } from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import type { AcknowledgedBodyCarry } from "@/stores/epics/open-epic/runtime/worker/named-body-obligations";

let restore: (() => void) | undefined;
let serial = 0;
let timeouts: CapturedTimeouts;

beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
  timeouts = captureTimeouts([5_000], "store.ts");
});

afterEach(() => {
  timeouts.restore();
  restore?.();
  restore = undefined;
  vi.restoreAllMocks();
});

const startingText = "a".repeat(8250);
const count = 300;

function word(index: number): string {
  return `w${String(index).padStart(3, "0")}`;
}

function textThrough(index: number, peer: boolean): string {
  const words = Array.from({ length: index }, (_, offset) => word(offset + 1));
  return [startingText, ...words, ...(peer ? ["peer"] : [])].join(" ");
}

function withPeerSuffix(update: Uint8Array, artifactId: string): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    // Concurrent appends sort the peer after the source writer at their shared anchor.
    doc.clientID = 6001;
    edits.append(
      0,
      "peer",
    )(doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

function paragraphsIn(
  update: Uint8Array,
  artifactId: string,
): readonly string[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return paragraphTexts(
      doc.getXmlFragment(artifactBodyFragmentName(artifactId)),
    );
  } finally {
    doc.destroy();
  }
}

async function makeThreeHundredAcknowledgedCuts() {
  const name = `position-first-archive-${++serial}`;
  const epicId = `epic-${name}`;
  const rig = await openReleaseRig({
    name,
    paragraphs: [startingText],
    minors: { pool: 6, computer: 6 },
    sourcePosition: 91,
    staysOnComputer: false,
  });
  const registry = __getOpenEpicRegistryForTests();
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected the pool source handle");

  await rig.type((fragment) => {
    assertTestFixture(fragment.doc, "expected the mounted source document");
    fragment.doc.clientID = 4001;
    edits.append(0, word(1))(fragment);
  });
  await rig.poolAnswers(138, 1);
  for (let end = 100; end <= count; end += 100) {
    const first = end === 100 ? 2 : end - 99;
    for (let index = first; index <= end; index++)
      rig.typeWithoutSending(edits.append(0, word(index)));
    await rig.send();
  }
  expect(rig.snapshot().shown).toEqual([textThrough(count, false)]);
  expect(rig.snapshot().poolWrites).toBe(2);

  await rig.poolAnswers(139, 1);
  const at139 = rig.poolSavedUpdate();
  expect(paragraphsIn(at139, rig.artifactId)).toEqual([textThrough(2, false)]);
  await rig.poolAnswers(140, 1);
  expect(rig.snapshot().pool).toEqual([textThrough(count, false)]);
  expect(rig.poolDelivery().owed).toBe(false);

  const acknowledged = source.readAcknowledgedBodyCarry?.(rig.artifactId);
  assertTestFixture(acknowledged, "expected acknowledged source cuts");
  expect(acknowledged).toHaveLength(count);
  expect(
    acknowledged.map(({ source: cut }) => cut.includedLocalSequence),
  ).toEqual(Array.from({ length: count }, (_, index) => index + 1));
  expect(
    [...new Set(acknowledged.map((cut) => cut.publishedSeq))].sort(),
  ).toEqual([138, 139, 140]);
  return { epicId, registry, rig, source, acknowledged, at139 };
}

function expectCapturesForUncreditedCuts(
  calls: readonly [string, number, RendererBodyBasis, Uint8Array][],
  acknowledged: readonly AcknowledgedBodyCarry[],
  seedPosition: number,
): void {
  const expected = acknowledged.filter(
    (cut) => cut.publishedSeq === null || cut.publishedSeq > seedPosition,
  );
  expect(
    calls.map(([guid, sequence, , update]) => [guid, sequence, update]),
  ).toEqual(
    expected.map(({ source }) => [
      source.sourceDocGuid,
      source.includedLocalSequence,
      source.rawUpdate,
    ]),
  );
}

it.each([
  { seed: "fully positioned", position: 140, missing: false, writes: 0 },
  {
    seed: "partially positioned with all edits",
    position: 139,
    missing: false,
    writes: 0,
  },
  {
    seed: "partially positioned with a missing tail",
    position: 139,
    missing: true,
    writes: 1,
  },
])(
  "reads only the uncredited suffix once with a $seed computer seed",
  async ({ position, missing, writes }) => {
    const { epicId, registry, rig, source, acknowledged, at139 } =
      await makeThreeHundredAcknowledgedCuts();
    const capture = vi.spyOn(AcknowledgedBodyCutReader.prototype, "capture");
    const expected = textThrough(count, true);
    const seed = withPeerSuffix(
      missing ? at139 : rig.poolSavedUpdate(),
      rig.artifactId,
    );
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: [expected],
      position,
      makeBody: makeBodyFromUpdate(seed),
    });
    if (missing) {
      await rig.drive();
      expect(timeouts.fire(5_000)).toBe(1);
    }
    await rig.reaches({ text: [expected], order: "exact" });
    expectCapturesForUncreditedCuts(capture.mock.calls, acknowledged, position);
    expect(rig.snapshot().computerWrites).toBe(writes);
    expect(rig.snapshot().computer).toEqual([expected]);
    expect(registry.bodyCarrySources(epicId)).not.toContain(source);
  },
);
