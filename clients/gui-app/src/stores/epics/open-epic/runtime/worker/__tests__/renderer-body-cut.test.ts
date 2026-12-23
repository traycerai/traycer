import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import {
  archiveBodyCut,
  captureRendererBodyCut,
  combineBodyCutCaptures,
  compactRendererBodyBasis,
  cutDocument,
  type RendererBodyBasis,
  type RendererBodyCutRef,
} from "../renderer-body-cut";

function authoredCuts() {
  const base = new Y.Doc();
  const edit = new Y.Doc();
  try {
    base.getMap("body").set("base", true);
    let basis: RendererBodyBasis = {
      update: Y.encodeStateAsUpdate(base),
      previous: null,
    };
    Y.applyUpdate(edit, basis.update);
    const baseUpdate = basis.update;
    const cuts: RendererBodyCutRef[] = [];
    const updates: Uint8Array[] = [];
    for (const name of ["A", "B", "C", "D"]) {
      // Use separate clients so a later independent operation may be
      // admitted while an older one is still renderer-owned.
      const author = new Y.Doc();
      try {
        author.getMap("body").set(name, true);
        const update = Y.encodeStateAsUpdate(author);
        updates.push(update);
        const sequence = cuts.length + 1;
        const before = basis;
        const authoredBasis: RendererBodyBasis = { update, previous: before };
        cuts.push({
          artifactId: "artifact",
          binding: "binding",
          cutId: name,
          attachment: "attachment",
          sequence,
          capture: () =>
            captureRendererBodyCut("guid", sequence, before, update),
          isOwed: () => true,
          state: () => "recoverable",
          workerAttachment: () => null,
          retire: () => {},
        });
        Y.applyUpdate(edit, update);
        basis = authoredBasis;
      } finally {
        author.destroy();
      }
    }
    return { baseUpdate, cuts, updates, basis };
  } finally {
    base.destroy();
    edit.destroy();
  }
}

it("keeps interleaved worker owners and exact renderer cuts in authored order", () => {
  const { baseUpdate, cuts, updates } = authoredCuts();
  const workerOwner = (
    cutId: string,
    update: Uint8Array,
    sequence: number,
  ) => ({
    artifactId: "artifact",
    cutId,
    source: {
      sourceDocGuid: "guid",
      baseUpdate,
      localUpdate: Y.mergeUpdates([baseUpdate, update]),
      includedLocalSequence: sequence,
    },
  });
  const manifest = combineBodyCutCaptures(
    {
      complete: true,
      bodyComplete: true,
      bodies: [
        workerOwner("worker-A", updates[0], 1),
        workerOwner("worker-C", updates[2], 3),
      ],
    },
    [cuts[1]],
  );

  expect(manifest.bodies.map((body) => body.cutId)).toEqual([
    "worker-A",
    "B",
    "worker-C",
  ]);
  expect(manifest.bodies.map((body) => body.rendererCuts ?? [])).toEqual([
    [],
    [cuts[1]],
    [],
  ]);
});

it("keeps equal worker bytes under their worker owner and renderer receipt", () => {
  const { cuts } = authoredCuts();
  const capture = cuts[1].capture();
  if (capture === null) throw new Error("Expected renderer capture");
  const manifest = combineBodyCutCaptures(
    {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: "artifact",
          cutId: "worker-B",
          source: {
            sourceDocGuid: capture.sourceDocGuid,
            baseUpdate: capture.baseUpdate,
            localUpdate: capture.localUpdate,
            includedLocalSequence: capture.includedLocalSequence,
          },
        },
      ],
    },
    [cuts[1]],
  );

  expect(manifest.bodies.map((body) => body.cutId)).toEqual(["worker-B", "B"]);
  expect(manifest.bodies[0]?.source.localUpdate).toEqual(
    manifest.bodies[1]?.source.localUpdate,
  );
  expect(manifest.bodies[0]?.rendererCuts).toBeUndefined();
  expect(manifest.bodies[1]?.rendererCuts).toEqual([cuts[1]]);
});

it("compacts later bases while older immutable cuts keep their authored view", () => {
  const { basis, cuts } = authoredCuts();
  const compacted = compactRendererBodyBasis(basis);
  expect(compacted.previous).toBeNull();
  const current = new Y.Doc();
  const previous = new Y.Doc();
  try {
    Y.applyUpdate(current, compacted.update);
    const first = cuts[0].capture();
    if (first === null)
      throw new Error("Expected the oldest cut to remain pinned");
    Y.applyUpdate(previous, first.baseUpdate);
    expect(previous.getMap("body").toJSON()).toEqual({ base: true });
    expect(current.getMap("body").toJSON()).toEqual({
      base: true,
      A: true,
      B: true,
      C: true,
      D: true,
    });
  } finally {
    current.destroy();
    previous.destroy();
  }
});

it("does not move an intervening edit already represented by another worker archive", () => {
  const { baseUpdate, cuts, updates } = authoredCuts();
  const manifest = combineBodyCutCaptures(
    {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: "artifact",
          cutId: "worker-A",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate: Y.mergeUpdates([baseUpdate, updates[0]]),
            includedLocalSequence: 1,
          },
        },
        {
          artifactId: "artifact",
          cutId: "worker-C",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate: Y.mergeUpdates([baseUpdate, updates[2]]),
            includedLocalSequence: 3,
          },
        },
      ],
    },
    [cuts[2], cuts[0], cuts[1]],
  );
  expect(manifest.bodies.map((body) => body.cutId)).toEqual([
    "worker-A",
    "A",
    "B",
    "worker-C",
    "C",
  ]);
  expect(manifest.bodies.flatMap((body) => body.rendererCuts ?? [])).toEqual(
    cuts.slice(0, 3),
  );
});

it("names the document an archived edit was made in, until it is settled", () => {
  const doc = new Y.Doc();
  onTestFinished(() => doc.destroy());
  const baseUpdate = Y.encodeStateAsUpdate(doc);
  doc.getText("body").insert(0, "typed");
  const archive = archiveBodyCut(
    {
      cutId: "cut-1",
      baseUpdate,
      localUpdate: Y.encodeStateAsUpdate(doc),
      sourceDocGuid: "left-document",
      includedLocalSequence: 1,
    },
    [],
    { artifactId: "artifact", binding: "binding", target: "attachment" },
  );
  if (archive === null) throw new Error("expected an archive");
  expect(archive.readHeld).toBeUndefined();
  expect(cutDocument(archive)).toBe("left-document");
  archive.retire();
  expect(cutDocument(archive)).toBeUndefined();
});
