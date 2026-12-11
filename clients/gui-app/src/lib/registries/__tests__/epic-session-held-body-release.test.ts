/**
 * A window that still owes work when the task
 * returns from the pool to the person's computer takes its copy once the
 * confirmed boundary is covered. The carry uses a proved counterpart or
 * preserves the authority paragraph beside the authored paragraph.
 *
 * Servers' frames are scripted (see `epic-session-held-body-release-rig.ts`); the registry,
 * controller, stores and workers are real. Every test checks three things: what
 * the window shows, what each server was sent, and what the document is in the
 * end.
 */
import { waitFor } from "@testing-library/react";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  edits,
  makeBodyFromUpdate,
  occurrences,
  paragraphBodyDoc,
  type BodyEdit,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type ReleaseRig,
  type SeedOptions,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";

/** Every server agrees on the current minor of `artifact.subscribe`. */
const CURRENT_MINORS = { pool: 5, computer: 5 };

const A = "vn2a";
const B = "vn2b";
const BASE = "published words";
const POOL_EDITOR_ACTOR = 4_001;

let restoreWorld: (() => void) | null = null;
let serial = 0;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

/** The text of the one paragraph, from the words after "published words". */
const line = (...words: readonly string[]): readonly string[] => [
  [BASE, ...words].join(" "),
];

function nextName(): string {
  serial += 1;
  return `release-${String(serial)}`;
}

type SeedLineage = "copied history" | "independent history";

function typeOnPool(rig: ReleaseRig, edit: BodyEdit): Promise<void> {
  return rig.type((fragment) => {
    assertTestFixture(fragment.doc, "expected the pool renderer replica");
    // The source editor sorts after the peer for concurrent appends at one anchor.
    fragment.doc.clientID = POOL_EDITOR_ACTOR;
    edit(fragment);
  });
}

async function poolAnsweredBThenLeft(
  rig: ReleaseRig,
  position: number | undefined,
): Promise<void> {
  rig.otherWindowTypesOnPool(A);
  await rig.type(edits.append(0, B));
  await rig.poolAnswers(position, undefined);
  await rig.poolLeaves();
}

function deleteRanges(update: Uint8Array) {
  return Array.from(Y.decodeUpdate(update).ds.clients.entries()).flatMap(
    ([client, ranges]) =>
      ranges.map(({ clock, len }) => ({ client, clock, len })),
  );
}

function subtractDeleteRange(
  start: number,
  end: number,
  existing: readonly { clock: number; len: number }[],
): [number, number][] {
  let parts: [number, number][] = [[start, end]];
  for (const range of existing) {
    const existingEnd = range.clock + range.len;
    parts = parts.flatMap(([partStart, partEnd]) => {
      if (existingEnd <= partStart || range.clock >= partEnd)
        return [[partStart, partEnd]];
      const remainder: [number, number][] = [];
      if (partStart < range.clock) remainder.push([partStart, range.clock]);
      if (existingEnd < partEnd) remainder.push([existingEnd, partEnd]);
      return remainder;
    });
  }
  return parts;
}

function newlyDeletedSeedItems(seed: Uint8Array, update: Uint8Array) {
  const seedVector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(seed));
  const existingDeletes = deleteRanges(seed);
  return deleteRanges(update).flatMap(({ client, clock, len }) => {
    const boundary = seedVector.get(client) ?? 0;
    return subtractDeleteRange(
      clock,
      clock + len,
      existingDeletes.filter((range) => range.client === client),
    ).flatMap(([start, end]) => {
      const seedEnd = Math.min(end, boundary);
      return start < seedEnd
        ? [{ client, clock: start, len: seedEnd - start }]
        : [];
    });
  });
}

function protectSeedParagraph(index: number) {
  let before: Uint8Array | undefined;
  return {
    capture: (doc: Y.Doc) => {
      before = Y.encodeStateAsUpdate(doc);
    },
    expectIntact: (rig: ReleaseRig) => {
      assertTestFixture(before, "expected the authority seed before carry");
      const saved = rig.computerSavedUpdate();
      const signature = (bytes: Uint8Array) => {
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, bytes);
          const body = doc.getXmlFragment(
            artifactBodyFragmentName(rig.artifactId),
          );
          const paragraph = body.get(index);
          expect(paragraph).toBeInstanceOf(Y.XmlElement);
          if (!(paragraph instanceof Y.XmlElement))
            throw new Error("expected a paragraph");
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText))
            throw new Error("expected a text leaf");
          const spans = Array.from(doc.store.clients.values()).flatMap(
            (items) =>
              items.flatMap((item) =>
                item instanceof Y.Item &&
                (item.parent === paragraph || item.parent === leaf)
                  ? [
                      {
                        id: item.id,
                        origin: item.origin,
                        rightOrigin: item.rightOrigin,
                        length: item.length,
                        deleted: item.deleted,
                        attribute: item.parentSub,
                      },
                    ]
                  : [],
              ),
          );
          const text: unknown = leaf.toDelta();
          return {
            paragraph: Y.createRelativePositionFromTypeIndex(paragraph, 0, -1)
              .type,
            leaf: Y.createRelativePositionFromTypeIndex(leaf, 0, -1).type,
            attributes: paragraph.getAttributes(),
            text,
            spans,
          };
        } finally {
          doc.destroy();
        }
      };
      expect(signature(saved)).toEqual(signature(before));
      const afterSeed = Y.diffUpdate(
        saved,
        Y.encodeStateVectorFromUpdate(before),
      );
      expect(newlyDeletedSeedItems(before, afterSeed)).toEqual([]);
    },
  };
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

// Somebody else saved a change in the paragraph the window typed in, and the
// window has no confirmed word in that paragraph (its `vda` is in the last).
// RELEASE.md, "Where the typing goes", the rows for the same place.
describe("another person changed the paragraph the typing is in", () => {
  async function typedBesideOther(
    seeded: string,
    typed: BodyEdit,
    sending: "never-sent" | "sent-not-answered",
    lineage: SeedLineage,
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: ["one", "word old", "two"],
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    const beforeVda = rig.poolSavedUpdate();
    await typeOnPool(rig, edits.append(2, "vda"));
    await rig.poolAnswers(72, undefined);
    const savedVda = Y.diffUpdate(
      rig.poolSavedUpdate(),
      Y.encodeStateVectorFromUpdate(beforeVda),
    );
    if (sending === "sent-not-answered") await rig.type(typed);
    await rig.poolLeaves();
    if (sending === "never-sent") rig.typeWithoutSending(typed);
    const target = protectSeedParagraph(1);
    const copied = lineage === "copied history";
    await rig.computerSeeds({
      paragraphs: ["one", seeded, "two vda"],
      position: 72,
      ...(copied
        ? {
            makeBody: (
              artifactId: string,
              paragraphs: readonly string[],
              clientId: number,
            ) => {
              const doc = makeBodyFromUpdate(beforeVda)(
                artifactId,
                paragraphs,
                clientId,
              );
              doc.clientID = 1;
              edits.append(
                1,
                "x",
              )(doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
              Y.applyUpdate(doc, savedVda);
              return doc;
            },
          }
        : {
            makeBody: (
              artifactId: string,
              paragraphs: readonly string[],
              clientId: number,
            ) => {
              const doc = paragraphBodyDoc(artifactId, paragraphs, clientId);
              target.capture(doc);
              return doc;
            },
          }),
    });
    return { rig, target };
  }

  it.each(["copied history", "independent history"] as const)(
    "positions: never-sent typing at the peer's insertion point on %s",
    async (lineage) => {
      const { rig, target } = await typedBesideOther(
        "word old x",
        edits.append(1, "vdb"),
        "never-sent",
        lineage,
      );
      const copied = lineage === "copied history";
      await rig.reaches({
        text: copied
          ? ["one", "word old x vdb", "two vda"]
          : ["one", "word old x", "word old vdb", "two vda"],
        order: "exact",
      });
      expect(rig.snapshot()).toMatchObject({
        poolWrites: 1,
        computerWrites: 1,
      });
      if (!copied) target.expectIntact(rig);
    },
    20_000,
  );

  // The pool may hold the typing or not, so the window takes the computer's
  // copy and keeps both lines.
  it("positions: the same typing, sent to the pool and not answered, is its own line", async () => {
    const { rig } = await typedBesideOther(
      "word old x",
      edits.append(1, "vdb"),
      "sent-not-answered",
      "independent history",
    );
    await rig.reaches({
      text: ["one", "word old x", "word old vdb", "two vda"],
      order: "exact",
    });
    expect(rig.snapshot().poolWrites, "the pool was sent each word once").toBe(
      2,
    );
  }, 20_000);

  it("positions: both replaced the same words with different text, both lines are kept", async () => {
    const { rig } = await typedBesideOther(
      "word new",
      edits.replace(1, "old", "mine"),
      "never-sent",
      "independent history",
    );
    await rig.reaches({
      text: ["one", "word new", "word mine", "two vda"],
      order: "exact",
    });
  }, 20_000);
});

// The pool's connection breaks with a word sent and not answered, and the
// window is on the computer before any answer. The pool had confirmed
// everything before that word at 70.
describe("the pool never answered the window's last typing", () => {
  const C = "vn2c";
  async function sentAndLeft(typed: BodyEdit): Promise<ReleaseRig> {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(typed);
    await rig.poolLeaves();
    return rig;
  }

  it("the computer's copy has the word and another person's: the window takes it, and what it typed since goes out", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    rig.typeWithoutSending(edits.append(0, C));
    await rig.computerSeeds({ paragraphs: line(B, A), position: 72 });

    await rig.reaches({ text: [...line(B, A), ...line(B, C)], order: "exact" });
  }, 20_000);

  it("the pool saves the word after the window took the copy without it: the word is there twice, not more", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.reaches({ text: [...line(A), ...line(B)], order: "exact" });
    await rig.computerEdits(edits.append(0, B), 72, "now");

    await rig.reaches({ text: [...line(A, B), ...line(B)], order: "exact" });
  }, 20_000);

  it("a deletion the computer's copy has too ends as one line", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    let deletion: Uint8Array | undefined;
    await rig.type((fragment) => {
      const doc = fragment.doc;
      assertTestFixture(doc, "expected the pool renderer replica");
      const capture = (update: Uint8Array) => {
        deletion = update;
      };
      doc.on("update", capture);
      try {
        edits.remove(0, "words")(fragment);
      } finally {
        doc.off("update", capture);
      }
    });
    assertTestFixture(deletion, "expected the renderer's deletion");
    const deleteFrame = deletion;
    expect(Y.decodeUpdate(deleteFrame).ds.clients.size).toBeGreaterThan(0);
    expect(rig.snapshot().poolWrites).toBe(1);
    expect(rig.poolDelivery().inFlight).toBe(true);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: ["published"],
      position: 72,
      makeBody: makeBodyFromUpdate(
        Y.mergeUpdates([rig.poolSavedUpdate(), deleteFrame]),
      ),
    });

    await rig.reaches({ text: ["published"], order: "exact" });
  }, 20_000);

  it("places an unanswered edit on the first writable seed and keeps a later peer edit", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    await rig.computerSeeds({ paragraphs: ["published"], position: 69 });
    await rig.drive();
    await rig.reaches({ text: ["published", ...line(B)], order: "exact" });
    await rig.computerEdits(edits.append(0, "words"), 70, "now");
    await rig.reaches({ text: [BASE, ...line(B)], order: "exact" });
    expect(rig.snapshot().computerWrites).toBe(1);
  }, 20_000);

  it("places the unpositioned confirmed edit together with its unanswered tail", async () => {
    const timeouts = captureTimeouts([5_000], "store.ts");
    try {
      const rig = await openReleaseRig({
        name: nextName(),
        paragraphs: line(),
        minors: CURRENT_MINORS,
        staysOnComputer: false,
      });
      await rig.type(edits.append(0, B));
      await rig.poolAnswers(undefined, undefined);
      await rig.type(edits.append(0, C));
      await rig.poolLeaves();
      await rig.computerSeeds({ paragraphs: line(A), position: 72 });
      await rig.drive();
      expect(timeouts.fire(5_000)).toBe(1);

      await rig.reaches({ text: [...line(A), ...line(B, C)], order: "exact" });
      expect(rig.snapshot().computerWrites).toBe(1);
    } finally {
      timeouts.restore();
    }
  }, 20_000);
});

describe("a held duplicate paragraph deletion reaches a newer independent successor", () => {
  it.each([0, 1])(
    "deletes duplicate Draft %i after pool detaches and retires its carry after save",
    async (index) => {
      const rig = await openReleaseRig({
        name: nextName(),
        paragraphs: ["Draft", "Draft", "Notes"],
        minors: CURRENT_MINORS,
        staysOnComputer: false,
      });
      await rig.poolLeaves();
      await rig.type(edits.removeParagraph(index));
      await rig.computerSeeds({
        paragraphs: ["Draft", "Draft", "Notes revised"],
        position: 72,
      });

      await rig.reaches({
        text: ["Draft", "Notes revised"],
        order: "exact",
      });
      expect(rig.snapshot()).toMatchObject({
        poolWrites: 0,
        computerWrites: 1,
        retained: 0,
        carrySources: 0,
        unsynced: false,
      });
    },
    20_000,
  );
});

it("places Alpha local beside Alpha peer when peer edits in the successor seed", async () => {
  const rig = await openReleaseRig({
    name: nextName(),
    paragraphs: ["Alpha", "Bravo", "Closing"],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  await rig.type(edits.append(2, "confirmed"));
  await rig.poolAnswers(72, undefined);
  rig.typeWithoutSending(edits.append(0, "local"));
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["Alpha peer", "Bravo peer", "Closing confirmed"],
    position: 73,
  });

  const expected = [
    "Alpha peer",
    "Alpha local",
    "Bravo peer",
    "Closing confirmed",
  ];
  await rig.reaches({ text: expected, order: "exact" });
  expect(rig.snapshot().computer).toEqual(expected);
}, 20_000);

it("places a held Status continuation after the peer-edited Status paragraph", async () => {
  const rig = await openReleaseRig({
    name: nextName(),
    paragraphs: ["Heading", "Status draft approved", "Footer"],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  await rig.type(edits.remove(1, "draft"));
  await rig.poolAnswers(72, undefined);
  expect(rig.snapshot().pool).toEqual(["Heading", "Status approved", "Footer"]);
  await rig.poolLeaves();
  await rig.type(edits.append(1, "today"));
  await rig.computerSeeds({
    paragraphs: [
      "Heading",
      "Status draft approved by Lee",
      "Footer",
      "Status approved",
    ],
    position: 73,
  });

  const expected = [
    "Heading",
    "Status draft approved by Lee",
    "Status approved today",
    "Footer",
    "Status approved",
  ];
  await rig.reaches({ text: expected, order: "exact" });
  expect(rig.snapshot().computer).toEqual(expected);
}, 20_000);

describe("readBodyDelivery on the session that served the pool", () => {
  async function typedAndSentB() {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    return rig;
  }

  it("says nothing is owed before anything is typed", async () => {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    expect(rig.poolDelivery()).toEqual({
      inFlight: false,
      owed: false,
      confirmed: null,
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([]);
  });

  it("says a batch is in flight from its send until its answer, and then who confirmed it", async () => {
    const rig = await typedAndSentB();
    expect(rig.poolDelivery()).toEqual({
      inFlight: true,
      owed: true,
      confirmed: null,
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);

    await rig.poolAnswers(72, undefined);
    const answered = rig.poolDelivery();
    expect(answered).toMatchObject({
      inFlight: false,
      owed: false,
      confirmed: { publishedSeq: 72 },
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([]);

    await rig.type(edits.append(0, "vn2c"));
    await rig.poolAnswers(73, undefined);
    const later = rig.poolDelivery();
    expect(later.confirmed?.publishedSeq).toBe(73);
    expect(later.confirmed?.revision).toBeGreaterThan(
      answered.confirmed?.revision ?? Infinity,
    );
  });

  it("states no position when the answer stated none", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(undefined, undefined);
    expect(rig.poolDelivery()).toMatchObject({
      inFlight: false,
      owed: false,
      confirmed: { publishedSeq: null },
    });
  });

  it("keeps a batch in flight when an answer does not reach it", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(72, undefined);
    await rig.type(edits.append(0, "vn2c"));
    // The pool answers again with the copy it had before the second batch.
    await rig.poolAnswers(72, 0);
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
    await rig.poolAnswers(73, undefined);
    expect(rig.poolDelivery()).toMatchObject({ inFlight: false, owed: false });
  });

  it("counts a typed edit the worker has not sent as owed and possibly in flight", async () => {
    const rig = await typedAndSentB();
    await rig.poolAnswers(72, undefined);
    rig.typeWithoutSending(edits.append(0, "vn2c"));
    expect(rig.poolDelivery()).toMatchObject({
      inFlight: true,
      owed: true,
      confirmed: { publishedSeq: 72 },
    });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);
    await rig.send();
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
  });

  it("keeps a batch whose lane was lost in flight", async () => {
    const rig = await typedAndSentB();
    await rig.poolLeaves();
    expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
    expect(rig.poolUndeliveredBodyIds()).toEqual([rig.artifactId]);
  });

  it("tells a listener when an answer can have changed, until it is stopped", async () => {
    const rig = await typedAndSentB();
    let calls = 0;
    const stop = rig.observePoolDelivery(() => {
      calls += 1;
    });
    await rig.poolAnswers(72, undefined);
    expect(calls).toBeGreaterThan(0);

    stop();
    const stopped = calls;
    await rig.type(edits.append(0, "vn2c"));
    await rig.poolAnswers(73, undefined);
    expect(calls).toBe(stopped);
  });
});

describe("a computer returns with shared Yjs history on a new body binding", () => {
  it.each([
    { label: "same authority epoch", epoch: "same" as const },
    { label: "new authority epoch", epoch: "new" as const },
  ])(
    "one shared-history write carries the confirmed cut and local tail, $label",
    async ({ epoch }) => {
      const rig = await openReleaseRig({
        name: nextName(),
        paragraphs: line(),
        minors: CURRENT_MINORS,
        staysOnComputer: true,
      });
      await rig.type(edits.append(0, "vda"));
      await rig.sameComputerAnswers();
      rig.sameComputerAway();
      await rig.type(edits.append(0, "vdb"));
      await rig.sameComputerReturns(line(), epoch, "seed-only", false);
      const waitingForAck = rig.snapshot();
      expect(waitingForAck.shown).toEqual(line("vda", "vdb"));
      expect(waitingForAck.computer).toEqual(line("vda", "vdb"));
      expect(waitingForAck.unsynced).toBe(true);
      expect(waitingForAck.computerWrites).toBe(1);
      expect(waitingForAck.carrySources).toBeGreaterThan(0);

      await rig.computerReplayLastWriteAndAcknowledge();
      await rig.reaches({
        text: line("vda", "vdb"),
        order: "exact",
      });
      const end = rig.snapshot();
      expect(end.computerWrites).toBe(1);
      expect(rig.successorAcknowledgementCount()).toBe(1);
      expect(occurrences(end.computer, "vdb")).toBe(1);
      expect(occurrences(end.computer, "vda")).toBe(1);
      const saved = new Y.Doc();
      try {
        Y.applyUpdate(saved, rig.computerSavedUpdate());
        const paragraph = saved
          .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
          .get(0);
        if (!(paragraph instanceof Y.XmlElement))
          throw new Error("expected saved paragraph");
        const text = paragraph.get(0);
        if (!(text instanceof Y.XmlText))
          throw new Error("expected saved paragraph text");
        expect([text.toString()]).toEqual(line("vda", "vdb"));
      } finally {
        saved.destroy();
      }
    },
    20_000,
  );
});

// The window's own new paragraph, typed while the document was held, goes to the
// computer, which saves it and never answers. When the task moves on to a pool,
// that pool's copy already holds the paragraph, at or after the confirmed
// word's position. The paragraph must be in the document once, and on the
// window once.
describe("a paragraph sent to a computer that never answered is not placed twice", () => {
  const NEW = "a new paragraph";
  const WITH_NEW = [`${BASE} ${B}`, NEW];

  async function movedToAPoolAgain(
    tile: "closed" | "open",
    poolCopy: readonly string[],
    peerEdit: BodyEdit | undefined,
  ) {
    const rig = await openReleaseRig({
      name: nextName(),
      paragraphs: line(),
      minors: CURRENT_MINORS,
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, B));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    rig.computerStopsAnswering();
    await rig.computerSeeds({
      paragraphs: line(B),
      position: 72,
      typedBeforeSeed: edits.insertParagraph(1, NEW),
    });
    await waitFor(() => expect(rig.snapshot().computerWrites).toBe(1));
    expect(rig.computerSaved()).toEqual(WITH_NEW);

    const copySaved = makeBodyFromUpdate(rig.computerSavedUpdate());
    rig.computerAway();
    if (tile === "closed") rig.closeTile();
    await rig.secondPoolSeeds(
      {
        paragraphs: poolCopy,
        makeBody: (artifactId, paragraphs, clientId) => {
          const doc = copySaved(artifactId, paragraphs, clientId);
          peerEdit?.(doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
          return doc;
        },
      },
      73,
    );
    if (tile === "closed") await rig.openTile();
    return rig;
  }

  it("positions: with the tile closed, the paragraph is in the document once and on the window once", async () => {
    const rig = await movedToAPoolAgain("closed", WITH_NEW, undefined);
    await rig.reaches({ text: WITH_NEW, order: "exact" });
    const end = rig.snapshot();
    expect(occurrences(end.computer, NEW)).toBe(1);
    expect(occurrences(end.shown ?? [], NEW)).toBe(1);
  }, 20_000);

  it.each(["closed", "open"] as const)(
    "positions: the paragraph is kept once beside another person's word, tile %s",
    async (tile) => {
      const copy = [`${BASE} ${B} other`, NEW];
      const rig = await movedToAPoolAgain(tile, copy, edits.append(0, "other"));
      await rig.reaches({ text: copy, order: "exact" });
    },
    20_000,
  );

  // What the base does with the tile open, recorded and not wished for: the
  // window takes the second pool's copy at once, reads synced, sends the pool
  // nothing, and shows the paragraph once. If a rule keeps the window held
  // because something was sent and not answered, this test is the one that
  // changes.
  it("positions: with the tile open, the base shows the paragraph once and reads synced", async () => {
    const rig = await movedToAPoolAgain("open", WITH_NEW, undefined);
    await rig.drive();
    expect(rig.snapshot()).toMatchObject({
      shown: WITH_NEW,
      computer: WITH_NEW,
      held: null,
      unsynced: false,
      computerWrites: 0,
    });
  }, 20_000);
});
