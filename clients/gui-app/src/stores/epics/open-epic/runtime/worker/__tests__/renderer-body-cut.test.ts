import { expect, it } from "vitest";
import * as Y from "yjs";
import {
  captureRendererBodyCut,
  combineBodyCutCaptures,
  compactRendererBodyBasis,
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

it("restores renderer authorship order when worker-owned edits straddle a refusal", () => {
  const { baseUpdate, cuts, updates } = authoredCuts();
  const localUpdate = Y.mergeUpdates([baseUpdate, updates[0], updates[2]]);
  const manifest = combineBodyCutCaptures(
    {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: "artifact",
          cutId: "worker-A-and-C",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate,
            includedLocalSequence: 3,
          },
        },
      ],
    },
    cuts.slice(0, 3),
  );
  expect(manifest.blocked).toBeUndefined();
  expect(manifest.bodies.map((body) => body.cutId)).toEqual(["A", "B", "C"]);
  expect(manifest.bodies.flatMap((body) => body.rendererCuts ?? [])).toEqual(
    cuts.slice(0, 3),
  );
});

it("blocks an interleaved worker aggregate whose extra edits have no order proof", () => {
  const { baseUpdate, cuts, updates } = authoredCuts();
  const localUpdate = Y.mergeUpdates([
    baseUpdate,
    updates[0],
    updates[2],
    updates[3],
  ]);
  const manifest = combineBodyCutCaptures(
    {
      complete: true,
      bodyComplete: true,
      bodies: [
        {
          artifactId: "artifact",
          cutId: "worker-A-C-and-D",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate,
            includedLocalSequence: 4,
          },
        },
      ],
    },
    cuts.slice(0, 3),
  );
  expect(manifest.blocked).toBe("unattributed-order");
  expect(manifest.bodyComplete).toBe(false);
  expect(manifest.bodies).toEqual([]);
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
          cutId: "worker-A-and-C",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate: Y.mergeUpdates([baseUpdate, updates[0], updates[2]]),
            includedLocalSequence: 3,
          },
        },
        {
          artifactId: "artifact",
          cutId: "worker-B",
          source: {
            sourceDocGuid: "guid",
            baseUpdate,
            localUpdate: Y.mergeUpdates([baseUpdate, updates[1]]),
            includedLocalSequence: 2,
          },
        },
      ],
    },
    [cuts[2], cuts[0], cuts[1]],
  );
  expect(manifest.blocked).toBeUndefined();
  expect(manifest.bodies.map((body) => body.cutId)).toEqual([
    "A",
    "worker-B",
    "C",
  ]);
  expect(manifest.bodies.flatMap((body) => body.rendererCuts ?? [])).toEqual(
    cuts.slice(0, 3),
  );
});
