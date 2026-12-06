import { afterEach, beforeEach, expect, it } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  edits,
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
