import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as factory from "@/lib/registries/epic-session-handle-factory";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import * as coverage from "@/stores/epics/open-epic/runtime/artifact-seed-coverage";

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
  await rig.type(edits.append(0, "confirmed"));
  await rig.sameComputerAnswers();
  if (seedHasAck) seed = rig.saveSourceSeed(92);
  if (offered) await rig.type(edits.suffix(0, "!"));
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
      (id, archive, candidate) => {
        const proof = prove(id, archive, candidate);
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
      expect(constructed).toHaveBeenCalledOnce();
      expect(winner).toBe(constructed.mock.results[0]?.value);
      const held = registry.heldArtifactBody(epicId, rig.artifactId);
      expect(held?.source).toBe(source);
      expect(held?.ownsBinding()).toBe(true);
      expect(source.getBodyWriteBinding?.()).toBe(binding);
      await pool.deliverSeed();
      await waitFor(() => expect(observed).toHaveBeenCalledOnce());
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
        winner?.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
          rig.artifactId
        ],
      ).toBe(1);
      expect(registry.peek(epicId)).toBe(winner);
    } finally {
      release();
    }
  },
);
