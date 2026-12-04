import { expect, it } from "vitest";
import * as Y from "yjs";
import {
  notePlacedBodyEdits,
  readEditsCoveredBySeed,
  readUnplacedBodyEdits,
  seedProvesUnseenBodyEdits,
} from "../proved-body-sources";

it("only uses an exact prior placement that the authority seed contains", () => {
  const outgoing = new Y.Doc();
  outgoing.getText("body").insert(0, "synthetic edit");
  const localUpdate = Y.encodeStateAsUpdate(outgoing);
  const placed = new Y.Doc();
  placed.getText("body").insert(0, "synthetic placed edit");
  const update = Y.encodeStateAsUpdate(placed);
  const succession = {
    source: {},
    artifactId: "synthetic",
    sourceDocGuid: "a",
    successorDocGuid: "b",
  };
  notePlacedBodyEdits(succession, { localUpdate, update, unanswered: true });
  const next = { ...succession, successorDocGuid: "c" };
  const unrelated = new Y.Doc();
  expect(readEditsCoveredBySeed(next, Y.snapshot(unrelated))).toBeNull();
  const covered = readEditsCoveredBySeed(next, Y.snapshot(placed));
  expect(covered).not.toBeNull();
  const empty = new Y.Doc();
  const remaining = readUnplacedBodyEdits(
    next,
    {
      sourceDocGuid: "a",
      baseUpdate: Y.encodeStateAsUpdate(empty),
      localUpdate,
      includedLocalSequence: 1,
    },
    false,
    covered,
  );
  const base = new Y.Doc();
  const local = new Y.Doc();
  Y.applyUpdate(base, remaining.source.baseUpdate);
  Y.applyUpdate(local, remaining.source.localUpdate);
  expect(Y.equalSnapshots(Y.snapshot(base), Y.snapshot(local))).toBe(true);
  for (const doc of [outgoing, placed, unrelated, empty, base, local])
    doc.destroy();
});

it("proves an unseen correction only when the exact basis is present", () => {
  const base = new Y.Doc();
  base.getText("body").insert(0, "synthetic base");
  const baseUpdate = Y.encodeStateAsUpdate(base);
  const local = new Y.Doc();
  Y.applyUpdate(local, baseUpdate);
  local.getText("body").insert(local.getText("body").length, " local");
  const source = {
    sourceDocGuid: "b",
    baseUpdate,
    localUpdate: Y.encodeStateAsUpdate(local),
    includedLocalSequence: 2,
  };
  const seed = new Y.Doc();
  Y.applyUpdate(seed, baseUpdate);
  seed.getText("body").insert(0, "peer ");
  expect(seedProvesUnseenBodyEdits(Y.snapshot(seed), source)).toBe(true);
  Y.applyUpdate(seed, source.localUpdate);
  expect(seedProvesUnseenBodyEdits(Y.snapshot(seed), source)).toBe(false);
  const peerDeletion = new Y.Doc();
  Y.applyUpdate(peerDeletion, baseUpdate);
  peerDeletion.getText("body").delete(0, 1);
  expect(seedProvesUnseenBodyEdits(Y.snapshot(peerDeletion), source)).toBe(
    false,
  );
  const unrelated = new Y.Doc();
  expect(seedProvesUnseenBodyEdits(Y.snapshot(unrelated), source)).toBe(false);
  for (const doc of [base, local, seed, peerDeletion, unrelated]) doc.destroy();
});
