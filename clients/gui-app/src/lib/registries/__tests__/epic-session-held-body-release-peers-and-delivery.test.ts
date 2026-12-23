/**
 * A held window returning from the pool to the person's computer when another
 * person changed the paragraph it typed in, when the pool never answered its
 * last typing, and what the session that served the pool says is still owed.
 * The shared setup is in `epic-session-held-body-release-test-support.ts`.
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
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  A,
  B,
  BASE,
  closeReleaseWorld,
  CURRENT_MINORS,
  line,
  nextName,
  openReleaseWorld,
  protectSeedParagraph,
  type SeedLineage,
  typeOnPool,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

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
    rig.serversRecordWhatArrived("answered");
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
        text: ["one", "word old x vdb", "two vda"],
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
  // copy and puts the typing into its line.
  it("positions: the same typing, sent to the pool and not answered, goes into the line once", async () => {
    const { rig } = await typedBesideOther(
      "word old x",
      edits.append(1, "vdb"),
      "sent-not-answered",
      "independent history",
    );
    await rig.reaches({
      text: ["one", "word old x vdb", "two vda"],
      order: "exact",
    });
    expect(rig.snapshot().poolWrites, "the pool was sent each word once").toBe(
      2,
    );
  }, 20_000);

  it("positions: both replaced the same words with different text, both words are kept", async () => {
    const { rig } = await typedBesideOther(
      "word new",
      edits.replace(1, "old", "mine"),
      "never-sent",
      "independent history",
    );
    await rig.reaches({
      text: ["one", "word new mine", "two vda"],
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
    rig.serversRecordWhatArrived("sent");
    rig.typeWithoutSending(edits.append(0, C));
    await rig.computerSeeds({ paragraphs: line(B, A), position: 72 });

    await rig.reaches({ text: line(B, A, C), order: "exact" });
  }, 20_000);

  it("the pool saves the word after the window took the copy without it: the word is there twice, not more", async () => {
    const rig = await sentAndLeft(edits.append(0, B));
    rig.serversRecordWhatArrived("answered");
    await rig.computerSeeds({ paragraphs: line(A), position: 71 });
    await rig.reaches({ text: line(A, B), order: "exact" });
    await rig.computerEdits(edits.append(0, B), 72, "now");

    await rig.reaches({ text: line(A, B, B), order: "exact" });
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
    rig.serversRecordWhatArrived("answered");
    await rig.computerSeeds({ paragraphs: ["published"], position: 69 });
    await rig.drive();
    await rig.reaches({ text: [`published ${B}`], order: "exact" });
    await rig.computerEdits(edits.append(0, "words"), 70, "now");
    await rig.reaches({ text: [`published ${B} words`], order: "exact" });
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
      rig.serversRecordWhatArrived("answered");
      await rig.type(edits.append(0, B));
      await rig.poolAnswers(undefined, undefined);
      await rig.type(edits.append(0, C));
      await rig.poolLeaves();
      await rig.computerSeeds({ paragraphs: line(A), position: 72 });
      await rig.drive();
      expect(timeouts.fire(5_000)).toBe(1);

      await rig.reaches({ text: line(A, B, C), order: "exact" });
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
      rig.serversRecordWhatArrived("answered");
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

it("puts what was typed after Alpha into Alpha peer when peer edits in the successor seed", async () => {
  const rig = await openReleaseRig({
    name: nextName(),
    paragraphs: ["Alpha", "Bravo", "Closing"],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  await rig.type(edits.append(2, "confirmed"));
  await rig.poolAnswers(72, undefined);
  rig.serversRecordWhatArrived("answered");
  rig.typeWithoutSending(edits.append(0, "local"));
  await rig.poolLeaves();
  await rig.computerSeeds({
    paragraphs: ["Alpha peer", "Bravo peer", "Closing confirmed"],
    position: 73,
  });

  const expected = ["Alpha peer local", "Bravo peer", "Closing confirmed"];
  await rig.reaches({ text: expected, order: "exact" });
  expect(rig.snapshot().computer).toEqual(expected);
}, 20_000);

it("puts a held Status continuation into the peer-edited Status paragraph", async () => {
  const rig = await openReleaseRig({
    name: nextName(),
    paragraphs: ["Heading", "Status draft approved", "Footer"],
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
  await rig.type(edits.remove(1, "draft"));
  await rig.poolAnswers(72, undefined);
  expect(rig.snapshot().pool).toEqual(["Heading", "Status approved", "Footer"]);
  rig.serversRecordWhatArrived("answered");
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
    "Status draft approved by Lee today",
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
