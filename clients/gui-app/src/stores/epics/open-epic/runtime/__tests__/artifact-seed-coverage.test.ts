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
  proveAcknowledgedArchive,
  readReceiptedReplayBase,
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

describe("receipted replay bases and acknowledged archives", () => {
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

  it("recovers the saved source prefix from the receipt and successor body", () => {
    const source = paragraphDoc("spec", "published words", 501);
    const baseUpdate = Y.encodeStateAsUpdate(source);
    const fragment = source.getXmlFragment(artifactBodyFragmentName("spec"));
    const continuation = new Y.XmlElement("paragraph");
    continuation.insert(0, [new Y.XmlText("confirmed continuation")]);
    fragment.insert(fragment.length, [continuation]);
    const successor = new Y.Doc();
    Y.applyUpdate(successor, baseUpdate);
    try {
      const replayBase = readReceiptedReplayBase(
        "spec",
        {
          sourceDocGuid: "source-guid",
          includedLocalSequence: 1,
          baseUpdate,
          localUpdate: Y.encodeStateAsUpdate(source),
        },
        coverage("source-guid", successor),
        Y.encodeStateAsUpdate(successor),
      );
      expect(replayBase).not.toBeNull();
      if (replayBase === null) throw new Error("expected a receipted prefix");
      const saved = new Y.Doc();
      try {
        Y.applyUpdate(saved, replayBase);
        expect(
          saved.getXmlFragment(artifactBodyFragmentName("spec")).toJSON(),
        ).toBe("<paragraph>published words</paragraph>");
      } finally {
        saved.destroy();
      }
    } finally {
      source.destroy();
      successor.destroy();
    }
  });

  it("proves an acknowledged canvas edit when the successor contains its original update", () => {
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
      const proofBefore = proveAcknowledgedArchive(
        "spec",
        archive,
        {
          update: Y.encodeStateAsUpdate(seed),
          receipt: undefined,
        },
        false,
      );
      expect(proofBefore).toBeNull();
      Y.applyUpdate(seed, archive[0].source.localUpdate);
      const proofAfter = proveAcknowledgedArchive(
        "spec",
        archive,
        {
          update: Y.encodeStateAsUpdate(seed),
          receipt: undefined,
        },
        false,
      );
      expect(proofAfter?.cuts.get("cut-a")).toBe(true);
      const peerRevision = new Y.Doc();
      write(peerRevision, layout("Different peer revision"), null);
      expect(
        proveAcknowledgedArchive(
          "spec",
          archive,
          {
            update: Y.encodeStateAsUpdate(peerRevision),
            receipt: undefined,
          },
          false,
        ),
      ).toBeNull();
      peerRevision.destroy();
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
        proveAcknowledgedArchive(
          "spec",
          archive,
          {
            update: seed,
            receipt: undefined,
          },
          false,
        ),
      ).toBe(null);
      const proof = proveAcknowledgedArchive(
        "spec",
        archive,
        {
          update: seed,
          receipt: afterBoth,
        },
        false,
      );
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": true,
      });
    });

    it("proves only the cuts its receipt contains, and says the rest are unproved", () => {
      const { archive, afterFirst } = acknowledgedCuts();
      const proof = proveAcknowledgedArchive(
        "spec",
        archive,
        {
          update: seedHolding(["tk1", "other window"]),
          receipt: afterFirst,
        },
        false,
      );
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": false,
      });
    });

    it("proves nothing from a receipt for another document", () => {
      const { archive, afterBoth } = acknowledgedCuts();
      expect(
        proveAcknowledgedArchive(
          "spec",
          archive,
          {
            update: seedHolding(["tk1", "tk2", "other window"]),
            receipt: { ...afterBoth, docGuid: "other-guid" },
          },
          false,
        ),
      ).toBe(null);
    });

    it("keeps an independently recreated acknowledged paragraph owed without a receipt", () => {
      const { archive } = acknowledgedCuts();
      expect(
        proveAcknowledgedArchive(
          "spec",
          archive,
          {
            update: seedHolding(["tk1"]),
            receipt: undefined,
          },
          false,
        ),
      ).toBeNull();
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
        proveAcknowledgedArchive(
          "spec",
          archive,
          {
            update: seed(),
            receipt: undefined,
            publishedSeq: seedPublishedSeq,
          },
          false,
        );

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
        const proof = proveAcknowledgedArchive(
          "spec",
          positioned(null, 8),
          {
            update: seed(),
            receipt: afterFirst,
            publishedSeq: 8,
          },
          false,
        );
        expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
          "cut-a": true,
          "cut-b": true,
        });
      });
    });
  });
});
