/**
 * Where a held window's never-sent typing lands when the task returns from the
 * pool to the person's computer, and what another person's change beside it
 * does to that. The shared setup is in
 * `epic-session-held-body-release-test-support.ts`.
 */
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  makeBodyFromUpdate,
  paragraphBodyDoc,
  type BodyEdit,
  openReleaseRig,
  type ReleaseRig,
  type SeedOptions,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  A,
  B,
  closeReleaseWorld,
  CURRENT_MINORS,
  line,
  newlyDeletedSeedItems,
  nextName,
  openReleaseWorld,
  protectSeedParagraph,
  type SeedLineage,
  typeOnPool,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

async function poolAnsweredBThenLeft(
  rig: ReleaseRig,
  position: number | undefined,
): Promise<void> {
  rig.otherWindowTypesOnPool(A);
  await rig.type(edits.append(0, B));
  await rig.poolAnswers(position, undefined);
  await rig.poolLeaves();
}

/** The pool saves b. The held replica never received the other window's a. */
async function openAnsweredRelease(
  lineage: SeedLineage,
  position: number | undefined,
) {
  const rig = await openReleaseRig({
    name: nextName(),
    paragraphs: line(),
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  rig.otherWindowTypesOnPool(A);
  await typeOnPool(rig, edits.append(0, B));
  await rig.poolAnswers(position, undefined);
  const withB = rig.poolSavedUpdate();
  await rig.poolLeaves();

  const target = protectSeedParagraph(0);
  const copied = lineage === "copied history";
  return {
    rig,
    seedWithB: (seed: SeedOptions) =>
      rig.computerSeeds({
        ...seed,
        makeBody: copied
          ? makeBodyFromUpdate(withB)
          : (artifactId, paragraphs, clientId) => {
              const doc = paragraphBodyDoc(artifactId, paragraphs, clientId);
              target.capture(doc);
              return doc;
            },
      }),
    reaches: async (
      native: readonly string[],
      divergent: readonly string[],
      computerWrites: number,
    ) => {
      await rig.reaches({
        text: copied ? native : [...line(A, B), ...divergent],
        order: "exact",
      });
      expect(rig.snapshot()).toMatchObject({ poolWrites: 1, computerWrites });
      if (!copied) target.expectIntact(rig);
    },
  };
}

describe.each(["copied history", "independent history"] as const)(
  "a held window places its never-sent typing from %s",
  (lineage) => {
    it.each([
      {
        label: "an insertion at the end",
        typed: [edits.append(0, "vn2c")],
        native: line(A, B, "vn2c"),
        divergent: line(B, "vn2c"),
      },
      {
        label: "an insertion in the middle",
        typed: [edits.after(0, "published", "vn2c")],
        native: [`published vn2c words ${A} ${B}`],
        divergent: [`published vn2c words ${B}`],
      },
      {
        label: "a correction of a confirmed word",
        typed: [edits.replace(0, B, "vn2B")],
        native: line(A, "vn2B"),
        divergent: line("vn2B"),
      },
      {
        label: "a deletion of a confirmed word",
        typed: [edits.remove(0, B)],
        native: line(A),
        divergent: line(),
      },
      {
        label: "a replacement of an unsent word",
        typed: [edits.append(0, "vn2c"), edits.replace(0, "vn2c", "vn2d")],
        native: line(A, B, "vn2d"),
        divergent: line(B, "vn2d"),
      },
    ])(
      "positions: $label is placed against the peer revision in the first seed",
      async ({ typed, native, divergent }) => {
        const { seedWithB, reaches } = await openAnsweredRelease(lineage, 72);
        await seedWithB({
          paragraphs: line(A, B),
          position: 72,
          typedBeforeSeed: (fragment) => {
            for (const edit of typed) edit(fragment);
          },
        });
        await reaches(native, divergent, 1);
      },
      20_000,
    );

    it("positions: pre-seed typing is placed once, then post-seed typing is an ordinary write", async () => {
      const { rig, seedWithB, reaches } = await openAnsweredRelease(
        lineage,
        72,
      );
      await seedWithB({
        paragraphs: line(A, B),
        position: 72,
        typedBeforeSeed: edits.append(0, "vn2c"),
      });
      await reaches(line(A, B, "vn2c"), line(B, "vn2c"), 1);

      const writesBeforeE = rig.snapshot().computerWrites;
      await rig.type(edits.append(0, "vn2d"));
      await rig.reaches({
        text:
          lineage === "copied history"
            ? line(A, B, "vn2c", "vn2d")
            : [...line(A, B, "vn2d"), ...line(B, "vn2c")],
        order: "exact",
      });
      expect(rig.snapshot()).toMatchObject({
        poolWrites: 1,
        computerWrites: writesBeforeE + 1,
      });
    }, 20_000);

    it("positions: a seed that already holds the answered word takes the typing made before it", async () => {
      const { seedWithB, reaches } = await openAnsweredRelease(lineage, 72);
      await seedWithB({
        paragraphs: line(A, B),
        position: 72,
        typedBeforeSeed: edits.append(0, "vn2c"),
      });

      await reaches(line(A, B, "vn2c"), line(B, "vn2c"), 1);
    }, 20_000);

    it("no position, the seed names the pool's document: the typing made before it is placed once", async () => {
      const { seedWithB, reaches } = await openAnsweredRelease(
        lineage,
        undefined,
      );
      await seedWithB({
        paragraphs: line(A, B),
        receipt: "pool-document",
        typedBeforeSeed: edits.append(0, "vn2c"),
      });

      await reaches(line(A, B, "vn2c"), line(B, "vn2c"), 1);
    }, 20_000);
  },
);

describe("seed item deletion guard", () => {
  it("detects a new seed-item deletion without counting an existing tombstone", () => {
    const doc = paragraphBodyDoc("seed-delete-control", line(A, B), 7_014);
    try {
      const body = doc.getXmlFragment(
        artifactBodyFragmentName("seed-delete-control"),
      );
      const paragraph = body.get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("expected a seed paragraph");
      const leaf = paragraph.get(0);
      if (!(leaf instanceof Y.XmlText)) throw new Error("expected a text leaf");

      const text = () => {
        const delta: unknown = leaf.toDelta();
        if (!Array.isArray(delta)) throw new Error("expected text delta");
        return delta
          .map((entry: unknown) => {
            if (
              typeof entry !== "object" ||
              entry === null ||
              !("insert" in entry) ||
              typeof entry.insert !== "string"
            )
              throw new Error("expected text insert");
            return entry.insert;
          })
          .join("");
      };

      const firstWord = text().lastIndexOf(A);
      expect(firstWord).toBeGreaterThanOrEqual(0);
      leaf.delete(firstWord, 1);
      const seed = Y.encodeStateAsUpdate(doc);

      const secondWord = text().lastIndexOf(B);
      expect(secondWord).toBeGreaterThanOrEqual(0);
      leaf.delete(secondWord, 1);
      const update = Y.diffUpdate(
        Y.encodeStateAsUpdate(doc),
        Y.encodeStateVectorFromUpdate(seed),
      );

      const deletedSeedItems = newlyDeletedSeedItems(seed, update);
      expect(deletedSeedItems).toHaveLength(1);
      expect(deletedSeedItems[0]?.len).toBe(1);
    } finally {
      doc.destroy();
    }
  });
});

describe("an independent seed with no certified prefix", () => {
  it("completes the seed paragraph in place when it is the writer's own words", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    await rig.poolAnswers(undefined, undefined);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: line(B),
      typedBeforeSeed: edits.append(0, "vn2c"),
    });

    await rig.reaches({
      text: line(B, "vn2c"),
      order: "exact",
    });
    expect(rig.snapshot().computerWrites).toBe(1);
  }, 20_000);
});

describe("a window with no further edits to place", () => {
  it("a window that owes nothing shows the computer's copy at once, and sends nothing", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.poolLeaves();
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });

    await rig.reaches({ text: line(A), order: "exact" });
    expect(rig.snapshot().computerWrites).toBe(0);
    expect(rig.snapshot().poolWrites).toBe(0);
  }, 20_000);

  it("a window with only confirmed work takes the copy without stopping the editor", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await poolAnsweredBThenLeft(rig, 72);
    await rig.computerSeeds({ paragraphs: line(A, B), position: 72 });

    await rig.reaches({ text: line(A, B), order: "exact" });
    const end = rig.snapshot();
    expect(end.suspensions.filter((call) => call.endsWith(":true"))).toEqual(
      [],
    );
    expect(end.computerWrites).toBe(0);
    expect(end.poolWrites).toBe(1);
  }, 20_000);
});

// Somebody else changed paragraph 0 while the window moved. The window's own
// work is in the other paragraphs, and the person's word `vda` was answered by
// the pool in the last one.
describe("another person changed the paragraph beside the typing", () => {
  const OLD = ["one", "word", "two"];

  async function otherChangedTheFirstParagraph(
    typed: BodyEdit,
    expected: readonly string[],
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: OLD,
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(2, "vda"));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    rig.typeWithoutSending(typed);
    await rig.computerSeeds({
      paragraphs: ["one x", "word", "two vda"],
      position: 72,
    });

    await rig.reaches({ text: expected, order: "exact" });
    expect(rig.snapshot().poolWrites, "the pool was sent vda only").toBe(1);
  }

  it.each([
    {
      label: "typing",
      typed: edits.append(1, "vdb"),
      expected: ["one x", "word vdb", "two vda"],
    },
    {
      label: "a correction of a confirmed word",
      typed: edits.replace(2, "vda", "vdx"),
      expected: ["one x", "word", "two vdx"],
    },
    {
      label: "a deleted confirmed word",
      typed: edits.remove(2, "vda"),
      expected: ["one x", "word", "two"],
    },
    {
      label: "a deleted paragraph",
      typed: edits.removeParagraph(1),
      expected: ["one x", "two vda"],
    },
    {
      label: "a new paragraph between two old ones",
      typed: edits.insertParagraph(1, "new"),
      expected: ["one x", "new", "word", "two vda"],
    },
  ])(
    "positions: $label ends in its own paragraph, once",
    async ({ typed, expected }) => {
      await otherChangedTheFirstParagraph(typed, expected);
    },
    20_000,
  );
});
