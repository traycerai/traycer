import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  applyCanvasJson,
  openCanvasLayout,
  type CanvasJsonV1,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  compareArtifactSeedCoverage,
  proveAcknowledgedArchive,
  readReceiptedReplayBase,
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "../artifact-seed-coverage";
import type { AcknowledgedBodyCarry } from "../worker/named-body-obligations";

import { BodyCarryAttempt, OwedBodyWork } from "../worker/owed-body-work";
import { stageBodyCarries } from "../worker/stage-body-carries";

function paragraphDoc(
  artifactId: string,
  text: string,
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  return doc;
}

function coverage(docGuid: string, doc: Y.Doc): ArtifactSeedCoverage {
  const bytes = Y.encodeSnapshot(Y.snapshot(doc));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return { docGuid, snapshotBase64: btoa(binary) };
}

describe("outgoing body seed coverage", () => {
  it("reuses a receipted saved offer when a peer revises another paragraph", () => {
    const source = paragraphDoc("spec", "Notes", 490);
    const baseUpdate = Y.encodeStateAsUpdate(source);
    const conclusion = new Y.XmlElement("paragraph");
    conclusion.insert(0, [new Y.XmlText("Draft conclusion")]);
    source
      .getXmlFragment(artifactBodyFragmentName("spec"))
      .insert(1, [conclusion]);
    const localUpdate = Y.encodeStateAsUpdate(source);
    const receipt = coverage("source-guid", source);
    const sourceCut = {
      sourceDocGuid: "source-guid",
      baseUpdate,
      localUpdate,
      includedLocalSequence: 1,
    };
    const successor = paragraphDoc("spec", "Notes", 491);
    const work = new OwedBodyWork();
    const detached = new Y.Doc({ guid: successor.guid });
    try {
      Y.applyUpdate(detached, Y.encodeStateAsUpdate(successor));
      const prepared = stageBodyCarries(
        "spec",
        {
          candidate: detached,
          authority: Y.snapshot(successor),
          attempt: new BodyCarryAttempt(),
        },
        [{ source: sourceCut, work, sourceBinding: "pool" }],
      );
      expect(prepared.placedCarries).toHaveLength(1);
      expect(prepared.update).not.toBeNull();
      expect(work.isOutstanding("pool", "spec", 1)).toBe(true);
      expect(
        detached.getXmlFragment(artifactBodyFragmentName("spec")).toJSON(),
      ).toBe(
        "<paragraph>Notes</paragraph><paragraph>Draft conclusion</paragraph>",
      );
    } finally {
      detached.destroy();
    }

    const notes = successor
      .getXmlFragment(artifactBodyFragmentName("spec"))
      .get(0);
    if (!(notes instanceof Y.XmlElement))
      throw new Error("Missing Notes paragraph");
    const text = notes.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("Missing Notes text");
    text.insert(5, " revised");
    const savedConclusion = new Y.XmlElement("paragraph");
    savedConclusion.insert(0, [new Y.XmlText("Draft conclusion")]);
    successor
      .getXmlFragment(artifactBodyFragmentName("spec"))
      .insert(1, [savedConclusion]);
    try {
      const successorUpdate = Y.encodeStateAsUpdate(successor);
      const replayBase = readReceiptedReplayBase(
        "spec",
        sourceCut,
        receipt,
        successorUpdate,
      );
      expect(replayBase).toEqual(localUpdate);
      const carry = {
        work,
        sourceBinding: "pool",
        source: {
          ...sourceCut,
          ...(replayBase === null ? {} : { baseUpdate: replayBase }),
        },
      };
      const staged = stageBodyCarries(
        "spec",
        {
          candidate: successor,
          authority: Y.snapshot(successor),
          attempt: new BodyCarryAttempt(),
        },
        [carry],
      );
      expect(work.isOutstanding("pool", "spec", 1)).toBe(true);
      expect(staged.placedCarries).toEqual([carry]);
      expect(staged.update).toBeNull();
      expect(
        successor.getXmlFragment(artifactBodyFragmentName("spec")).toJSON(),
      ).toBe(
        "<paragraph>Notes revised</paragraph><paragraph>Draft conclusion</paragraph>",
      );

      const stateVector = Y.encodeStateVector(source);
      source.getXmlFragment(artifactBodyFragmentName("spec")).delete(0, 1);
      const withDeletion = {
        ...sourceCut,
        localUpdate: Y.encodeStateAsUpdate(source),
      };
      expect(Y.encodeStateVector(source)).toEqual(stateVector);
      expect(
        readReceiptedReplayBase("spec", withDeletion, receipt, successorUpdate),
      ).toBeNull();

      const invalidReceipts = [
        { ...receipt, snapshotBase64: "not-a-snapshot" },
        { ...receipt, docGuid: "foreign-guid" },
      ];
      for (const invalidReceipt of invalidReceipts) {
        const recovered = readReceiptedReplayBase(
          "spec",
          sourceCut,
          invalidReceipt,
          successorUpdate,
        );
        expect(recovered).toBeNull();
        const unchanged = {
          ...sourceCut,
          ...(recovered === null ? {} : { baseUpdate: recovered }),
        };
        expect(unchanged.baseUpdate).toEqual(baseUpdate);
      }
    } finally {
      source.destroy();
      successor.destroy();
    }
  });

  it("does not infer coverage from equal Markdown when a comparable receipt is insufficient", () => {
    const source = paragraphDoc("spec", "same rendered words", 501);
    const independentlyWrittenSeed = paragraphDoc(
      "spec",
      "same rendered words",
      502,
    );
    try {
      const required = coverage("source-guid", source);
      const candidate = coverage("source-guid", independentlyWrittenSeed);
      const requirement: ArtifactSeedRequirement = {
        artifactId: "spec",
        sourceDocGuid: "source-guid",
        receipt: required,
        coveredUpdate: Y.encodeStateAsUpdate(source),
        offered: false,
        publishedSeq: null,
      };

      expect(compareArtifactSeedCoverage(candidate, required)).toBe(
        "insufficient",
      );
      expect(
        seedCoversOutgoingBody(
          requirement,
          candidate,
          Y.encodeStateAsUpdate(independentlyWrittenSeed),
        ),
      ).toBe(false);
    } finally {
      source.destroy();
      independentlyWrittenSeed.destroy();
    }
  });

  it.each([
    { receipt: "foreign" as const, body: "equal" as const, expected: true },
    {
      receipt: "foreign" as const,
      body: "different" as const,
      expected: false,
    },
    { receipt: "absent" as const, body: "equal" as const, expected: true },
    { receipt: "absent" as const, body: "different" as const, expected: false },
  ])(
    "uses rendered equality for $receipt receipt and $body body",
    ({ receipt, body, expected }) => {
      const outgoing = paragraphDoc("spec", "outgoing words", 601);
      const seed = paragraphDoc(
        "spec",
        body === "equal" ? "outgoing words" : "other words",
        602,
      );
      try {
        const requirement: ArtifactSeedRequirement = {
          artifactId: "spec",
          sourceDocGuid: "source-guid",
          receipt: coverage("source-guid", outgoing),
          coveredUpdate: Y.encodeStateAsUpdate(outgoing),
          offered: false,
          publishedSeq: null,
        };
        const candidate =
          receipt === "foreign" ? coverage("foreign-guid", seed) : undefined;
        expect(
          seedCoversOutgoingBody(
            requirement,
            candidate,
            Y.encodeStateAsUpdate(seed),
          ),
        ).toBe(expected);
      } finally {
        outgoing.destroy();
        seed.destroy();
      }
    },
  );

  it("requires a same-origin delete set even when the state vectors match", () => {
    const covered = paragraphDoc("spec", "delete me", 701);
    const candidateSeed = new Y.Doc();
    Y.applyUpdate(candidateSeed, Y.encodeStateAsUpdate(covered));
    const paragraph = covered
      .getXmlFragment(artifactBodyFragmentName("spec"))
      .get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected the body paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected paragraph text");
    }
    text.delete(0, text.length);
    try {
      const required = coverage("source-guid", covered);
      const candidate = coverage("source-guid", candidateSeed);
      expect(Array.from(Y.encodeStateVector(covered))).toEqual(
        Array.from(Y.encodeStateVector(candidateSeed)),
      );
      expect(compareArtifactSeedCoverage(candidate, required)).toBe(
        "insufficient",
      );
      const requirement: ArtifactSeedRequirement = {
        artifactId: "spec",
        sourceDocGuid: "source-guid",
        receipt: required,
        coveredUpdate: Y.encodeStateAsUpdate(covered),
        offered: false,
        publishedSeq: null,
      };
      expect(
        seedCoversOutgoingBody(
          requirement,
          candidate,
          Y.encodeStateAsUpdate(candidateSeed),
        ),
      ).toBe(false);
    } finally {
      covered.destroy();
      candidateSeed.destroy();
    }
  });

  it("proves an acknowledged canvas edit from its exact layout boundary", () => {
    const source = new Y.Doc();
    const seed = new Y.Doc();
    function layout(title: string): CanvasJsonV1 {
      return {
        v: 1,
        title,
        pages: [{ id: "page-a", name: "Page A" }],
        boards: {},
        notes: {},
        order: [],
      };
    }
    function write(
      doc: Y.Doc,
      value: CanvasJsonV1,
      baseline: CanvasJsonV1 | null,
    ) {
      applyCanvasJson(openCanvasLayout(doc, "spec"), value, {
        protectedBoardPaths: [],
        baseline,
      });
    }
    try {
      const before = layout("Before save");
      const after = layout("Locally acknowledged");
      write(source, before, null);
      const baseUpdate = Y.encodeStateAsUpdate(source);
      const baseVector = Y.encodeStateVector(source);
      write(source, after, before);
      const archive = [
        {
          artifactId: "spec",
          binding: "binding-a",
          attachment: "attachment-a",
          cutId: "cut-a",
          publishedSeq: null,
          source: {
            sourceDocGuid: "source-guid",
            includedLocalSequence: 1,
            baseUpdate,
            localUpdate: Y.encodeStateAsUpdate(source),
            rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
          },
        },
      ];
      write(seed, before, null);
      const proofBefore = proveAcknowledgedArchive("spec", archive, {
        update: Y.encodeStateAsUpdate(seed),
        receipt: undefined,
      });
      expect(proofBefore?.cuts.get("cut-a")).toBe(false);
      write(seed, after, before);
      const proofAfter = proveAcknowledgedArchive("spec", archive, {
        update: Y.encodeStateAsUpdate(seed),
        receipt: undefined,
      });
      expect(proofAfter?.cuts.get("cut-a")).toBe(true);
      write(seed, layout("Different peer revision"), after);
      expect(
        proveAcknowledgedArchive("spec", archive, {
          update: Y.encodeStateAsUpdate(seed),
          receipt: undefined,
        }),
      ).toBeNull();
    } finally {
      source.destroy();
      seed.destroy();
    }
  });

  describe("an acknowledged cut and the seed's receipt for its document", () => {
    // The window's document: a published paragraph, then two acknowledged
    // words, each its own cut.
    function acknowledgedCuts() {
      const source = paragraphDoc("spec", "published words", 611);
      const fragment = source.getXmlFragment(artifactBodyFragmentName("spec"));
      const cut = (cutId: string, word: string, sequence: number) => {
        const baseUpdate = Y.encodeStateAsUpdate(source);
        const baseVector = Y.encodeStateVector(source);
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(word)]);
        fragment.insert(fragment.length, [paragraph]);
        return {
          artifactId: "spec",
          binding: "binding-a",
          attachment: "attachment-a",
          cutId,
          publishedSeq: null,
          source: {
            sourceDocGuid: "source-guid",
            includedLocalSequence: sequence,
            baseUpdate,
            localUpdate: Y.encodeStateAsUpdate(source),
            rawUpdate: Y.encodeStateAsUpdate(source, baseVector),
          },
        };
      };
      const first = cut("cut-a", "tk1", 1);
      const afterFirst = coverage("source-guid", source);
      const second = cut("cut-b", "tk2", 2);
      const afterBoth = coverage("source-guid", source);
      source.destroy();
      return { archive: [first, second], afterFirst, afterBoth };
    }
    // The successor's seed: another document holding the cuts' words and a
    // word another window typed after them.
    function seedHolding(words: readonly string[]): Uint8Array {
      const seed = paragraphDoc("spec", "published words", 612);
      const fragment = seed.getXmlFragment(artifactBodyFragmentName("spec"));
      for (const word of words) {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText(word)]);
        fragment.insert(fragment.length, [paragraph]);
      }
      const update = Y.encodeStateAsUpdate(seed);
      seed.destroy();
      return update;
    }

    it("proves every cut its receipt contains, whatever later words the seed holds", () => {
      const { archive, afterBoth } = acknowledgedCuts();
      const seed = seedHolding(["tk1", "tk2", "other window"]);
      expect(
        proveAcknowledgedArchive("spec", archive, {
          update: seed,
          receipt: undefined,
        }),
      ).toBe(null);
      const proof = proveAcknowledgedArchive("spec", archive, {
        update: seed,
        receipt: afterBoth,
      });
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": true,
      });
    });

    it("proves only the cuts its receipt contains, and says the rest are unproved", () => {
      const { archive, afterFirst } = acknowledgedCuts();
      const proof = proveAcknowledgedArchive("spec", archive, {
        update: seedHolding(["tk1", "other window"]),
        receipt: afterFirst,
      });
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": false,
      });
    });

    it("proves nothing from a receipt for another document", () => {
      const { archive, afterBoth } = acknowledgedCuts();
      expect(
        proveAcknowledgedArchive("spec", archive, {
          update: seedHolding(["tk1", "tk2", "other window"]),
          receipt: { ...afterBoth, docGuid: "other-guid" },
        }),
      ).toBe(null);
    });

    it("keeps the structural answer and adds what the receipt proves", () => {
      const { archive, afterFirst } = acknowledgedCuts();
      // The seed is cut-a's local body exactly, so the structure finds cut-b
      // missing from it; the receipt agrees cut-a is held and adds nothing more.
      const proof = proveAcknowledgedArchive("spec", archive, {
        update: seedHolding(["tk1"]),
        receipt: afterFirst,
      });
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": false,
      });
    });

    describe("and the seed's chain position", () => {
      // cut-a acknowledged in the revision at 5, cut-b at 8. The seed holds
      // another window's word, so neither the structure nor a receipt for
      // another document proves anything.
      function positioned(
        first: number | null,
        second: number | null,
      ): AcknowledgedBodyCarry[] {
        const [a, b] = acknowledgedCuts().archive;
        return [
          { ...a, publishedSeq: first },
          { ...b, publishedSeq: second },
        ];
      }
      const seed = () => seedHolding(["tk1", "tk2", "other window"]);
      const prove = (
        archive: readonly AcknowledgedBodyCarry[],
        seedPublishedSeq: number | undefined,
      ) =>
        proveAcknowledgedArchive("spec", archive, {
          update: seed(),
          receipt: undefined,
          publishedSeq: seedPublishedSeq,
        });

      it.each([
        { seedSeq: 8, expected: { "cut-a": true, "cut-b": true } },
        { seedSeq: 9, expected: { "cut-a": true, "cut-b": true } },
        { seedSeq: 5, expected: { "cut-a": true, "cut-b": false } },
      ])(
        "proves each cut at or below a seed at $seedSeq",
        ({ seedSeq, expected }) => {
          expect(
            Object.fromEntries(prove(positioned(5, 8), seedSeq)?.cuts ?? []),
          ).toEqual(expected);
        },
      );

      it("proves nothing from a seed below every position", () => {
        expect(prove(positioned(5, 8), 4)).toBeNull();
      });

      it("proves nothing from a seed that states no position", () => {
        expect(prove(positioned(5, 8), undefined)).toBeNull();
      });

      it("proves nothing for an entry acknowledged with no position", () => {
        expect(
          Object.fromEntries(prove(positioned(null, 8), 99)?.cuts ?? []),
        ).toEqual({ "cut-a": false, "cut-b": true });
      });

      it("adds to what a receipt proves", () => {
        const { afterFirst } = acknowledgedCuts();
        const proof = proveAcknowledgedArchive("spec", positioned(null, 8), {
          update: seed(),
          receipt: afterFirst,
          publishedSeq: 8,
        });
        expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
          "cut-a": true,
          "cut-b": true,
        });
      });
    });
  });
});
