import { expect, it } from "vitest";
import { commentText, RecordIndex, sampleRecords } from "../records";
import { nestedRows } from "../tree";

it("keeps filtered children and cyclic records reachable exactly once", () => {
  const rows = nestedRows([
    { id: "a", parentId: "b" },
    { id: "b", parentId: "a" },
    { id: "c", parentId: "missing" },
    { id: "d", parentId: "c" },
  ]);
  expect(rows.map((row) => [row.item.id, row.depth])).toEqual([
    ["c", 0],
    ["d", 1],
    ["a", 0],
    ["b", 1],
  ]);
});

it("rejects stale revisions and preserves artifact and comment removals", () => {
  const { artifacts, threads } = sampleRecords("Checkout");
  const index = new RecordIndex({
    authorityEpoch: "one",
    artifactRecords: artifacts,
    deletedArtifacts: [],
    commentThreads: threads,
    reconciledWithCloud: true,
  });
  const delta = {
    authorityEpoch: "one",
    artifactTombstones: [],
    artifactUpserts: [],
    commentThreadUpserts: [],
    commentThreadRemovals: [],
  };
  const plan = artifacts[0];
  const thread = threads[0];
  index.apply({
    ...delta,
    artifactUpserts: [{ ...plan, title: "Updated", revision: 3 }],
    commentThreadRemovals: [
      { artifactId: plan.id, threadId: thread.threadId, revision: 2 },
    ],
  });
  index.apply({
    ...delta,
    artifactUpserts: [{ ...plan, title: "Stale", revision: 2 }],
    commentThreadUpserts: [{ ...thread, revision: 4 }],
  });
  expect(index.view().artifacts[0].title).toBe("Updated");
  expect(index.view().threads).toEqual([]);
  index.apply({
    ...delta,
    artifactTombstones: [
      {
        id: plan.id,
        kind: "spec",
        title: "Updated",
        deletedAt: "2026-01-01",
        revision: 1,
      },
    ],
  });
  index.apply({ ...delta, artifactUpserts: [{ ...plan, revision: 4 }] });
  expect(index.view().artifacts.map((a) => a.id)).toEqual(["test"]);
  expect(index.apply({ ...delta, authorityEpoch: "two" })).toBe(false);
});

it("preserves paragraphs, hard breaks and mentions in comment previews", () => {
  expect(
    commentText({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { label: "Lee" } },
            { type: "text", text: " updated" },
            { type: "hardBreak" },
            { type: "text", text: "a file." },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "Review it." }] },
      ],
    }),
  ).toBe("@Lee updated\na file.\nReview it.");
});
