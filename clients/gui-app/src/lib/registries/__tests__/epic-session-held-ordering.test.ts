import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import * as factory from "@/lib/registries/epic-session-handle-factory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import * as coverage from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";
import { snapshotContainsBodyUpdate } from "@/stores/epics/open-epic/runtime/body-update-coverage";
import { decodeBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

let restore: (() => void) | undefined;
beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});
afterEach(() => {
  restore?.();
  vi.restoreAllMocks();
});

const scenarios = [
  ...[false, true].flatMap((offered) =>
    [false, true].map((reader) => ({
      seedHasAck: false,
      offered,
      reader,
      lateKey: false,
    })),
  ),
  ...[false, true].map((lateKey) => ({
    seedHasAck: true,
    offered: true,
    reader: false,
    lateKey,
  })),
];

interface RecoveryScenario {
  readonly seedHasAck: boolean;
  readonly offered: boolean;
  readonly reader: boolean;
  readonly lateKey: boolean;
}

async function sendUnansweredSuffix(rig: ReleaseRig) {
  const lane = rig.transportSpy.sessions[0]?.bodyLanes.find(
    (item) => item.artifactId === rig.artifactId && !item.closed,
  );
  if (!lane) throw new Error("expected the computer's open body lane");
  const before = lane.updates.length;
  await rig.type(edits.suffix(0, "!"));
  const offer = lane.updates.at(before);
  if (!offer) throw new Error("expected the unanswered suffix on the wire");
  return offer;
}

async function prepareComputer({
  seedHasAck,
  offered,
  reader,
  lateKey,
}: RecoveryScenario) {
  const name = `held-${String(seedHasAck)}-${String(offered)}-${String(reader)}-${String(lateKey)}`;
  const registry = __getOpenEpicRegistryForTests();
  const rig = await openReleaseRig({
    name,
    paragraphs: ["start base"],
    minors: { computer: 5, pool: 5 },
    sourcePosition: 91,
    staysOnComputer: true,
  });
  const epicId = `epic-${name}`;
  const source = registry.peek(epicId);
  if (!source) throw new Error("expected the installed computer");
  const binding = source.getBodyWriteBinding?.();
  let seed = rig.saveSourceSeed(91);
  // The successor can advance on the chain while its source receipt stays old.
  const higherPosition = offered && !reader && !seedHasAck;
  if (higherPosition) {
    await rig.publishSourcePosition(99);
    seed = { ...seed, position: 101 };
  }
  await rig.type(edits.append(0, "confirmed"));
  await rig.sameComputerAnswers();
  if (seedHasAck) seed = rig.saveSourceSeed(92);
  const receipt = Y.decodeSnapshot(decodeBase64(seed.receipt.snapshotBase64));
  if (offered) {
    const offer = await sendUnansweredSuffix(rig);
    expect(offer.docGuid).toBe(seed.receipt.docGuid);
    expect(snapshotContainsBodyUpdate(receipt, offer.update)).toBe(false);
  }
  const sourceRooms = source.store.getState().artifactRooms;
  expect(sourceRooms.onChainByArtifactId?.[rig.artifactId]).toBe(true);
  expect(sourceRooms.bodyPublishedSeqByArtifactId?.[rig.artifactId]).toBe(
    higherPosition ? 99 : 91,
  );
  expect(source.readBodyDelivery?.(rig.artifactId)).toMatchObject({
    inFlight: offered,
    confirmed: { publishedSeq: null },
  });
  const archive = source.readAcknowledgedBodyCarry?.(rig.artifactId);
  expect(archive).toMatchObject([
    { publishedSeq: null, source: { sourceDocGuid: seed.receipt.docGuid } },
  ]);
  const cut = archive?.at(0);
  if (!cut) throw new Error("expected the acknowledged source cut");
  expect(snapshotContainsBodyUpdate(receipt, cut.source.rawUpdate)).toBe(
    seedHasAck,
  );
  rig.sameComputerAway();
  if (!lateKey) {
    rig.typeWithoutSending(edits.append(0, "held"));
    await rig.send();
  }
  return { rig, source, registry, epicId, seed, cut, binding };
}

it.each(scenarios)(
  "converges with source ACK in seed=$seedHasAck, unanswered offer=$offered, concurrent reader=$reader, held key during capture=$lateKey",
  async ({ seedHasAck, offered, reader, lateKey }) => {
    const { rig, source, registry, epicId, seed, cut, binding } =
      await prepareComputer({ seedHasAck, offered, reader, lateKey });
    const constructed = vi.spyOn(factory, "createEpicSessionHandle");
    const prove = coverage.proveAcknowledgedArchive;
    const verdicts = new Map<number | undefined, boolean>();
    vi.spyOn(coverage, "proveAcknowledgedArchive").mockImplementation(
      (id, archive, candidate, cloudAcknowledged) => {
        const proof = prove(id, archive, candidate, cloudAcknowledged);
        if (
          id === rig.artifactId &&
          archive.some((entry) => entry.cutId === cut.cutId)
        ) {
          expect(candidate.receipt).toEqual(seed.receipt);
          verdicts.set(
            candidate.publishedSeq,
            proof?.cuts.get(cut.cutId) === true,
          );
        }
        return proof;
      },
    );
    const observed = vi.fn();
    const release = rig.holdSourceCapture(observed);
    try {
      const pool = await rig.openPoolFromComputer(seed);
      const winner = registry.peek(epicId);
      assertTestFixture(winner, "expected the installed pool candidate");
      expect(constructed).toHaveBeenCalledOnce();
      expect(winner).toBe(constructed.mock.results[0]?.value);
      const held = registry.heldArtifactBody(epicId, rig.artifactId);
      expect(held?.source).toBe(source);
      expect(held?.ownsBinding()).toBe(true);
      expect(source.getBodyWriteBinding?.()).toBe(binding);
      await pool.deliverSeed();
      await waitFor(() => expect(observed).toHaveBeenCalledOnce());
      const rooms = winner.store.getState().artifactRooms;
      const poolGuid = rooms.docGuidByArtifactId?.[rig.artifactId];
      expect(poolGuid).toEqual(expect.any(String));
      expect(poolGuid).not.toBe(cut.source.sourceDocGuid);
      expect(rooms.bodyPublishedSeqByArtifactId?.[rig.artifactId]).toBe(
        seed.position,
      );
      if (lateKey) {
        rig.typeWithoutSending(edits.append(0, "held"));
        await rig.send();
      }
      const writer = offered ? "base confirmed! held" : "base confirmed held";
      expect(rig.snapshot().shown).toEqual([`start ${writer}`]);
      if (reader) {
        await pool.readerUpdates(edits.after(0, "start", "reader"), 92);
        expect(pool.saved()).toEqual(["start reader base"]);
      }
      release();
      const expected = [reader ? `start reader ${writer}` : `start ${writer}`];
      await waitFor(() => expect(pool.writes()).toBeGreaterThan(0));
      expect(rig.snapshot().unsynced).toBe(true);
      expect(registry.bodyCarrySources(epicId)).toContain(source);
      expect(verdicts.get(reader ? 92 : seed.position)).toBe(seedHasAck);
      await waitFor(async () => {
        await pool.acknowledgeWrites();
        expect(pool.saved()).toEqual(expected);
        expect(rig.snapshot()).toMatchObject({
          shown: expected,
          held: null,
          unsynced: false,
          retained: 0,
          carrySources: 0,
        });
      });
      expect(
        winner.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
          rig.artifactId
        ],
      ).toBe(1);
      expect(registry.peek(epicId)).toBe(winner);
    } finally {
      release();
    }
  },
);
