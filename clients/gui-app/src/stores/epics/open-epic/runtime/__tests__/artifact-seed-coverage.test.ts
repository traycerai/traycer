import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { proveAcknowledgedArchive } from "../artifact-seed-coverage";
import { NO_SESSION_RECORDS, readSessionRecords } from "../session-records";
import type { AcknowledgedBodyCarry } from "../worker/named-body-obligations";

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

describe("acknowledged archives", () => {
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
          NO_SESSION_RECORDS,
        ),
      ).toBe(null);
      const proof = proveAcknowledgedArchive(
        "spec",
        archive,
        {
          update: seed,
          receipt: afterBoth,
        },
        NO_SESSION_RECORDS,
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
        NO_SESSION_RECORDS,
      );
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": false,
      });
    });

    it("proves nothing for a cut without the beginning of its history", () => {
      const source = paragraphDoc("spec", "Notes", 490);
      const receipt = coverage("source-guid", source);
      const known = Y.encodeStateVector(source);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText("Unsaved")]);
      source
        .getXmlFragment(artifactBodyFragmentName("spec"))
        .insert(1, [paragraph]);
      const seed = paragraphDoc("spec", "Notes", 491);
      const partial = Y.encodeStateAsUpdate(source, known);
      const cut = {
        artifactId: "spec",
        binding: "binding-a",
        attachment: "attachment-a",
        cutId: "partial",
        publishedSeq: null,
        source: {
          sourceDocGuid: "source-guid",
          baseUpdate: Y.encodeStateAsUpdate(new Y.Doc()),
          localUpdate: partial,
          rawUpdate: partial,
          includedLocalSequence: 1,
        },
      };
      expect(
        proveAcknowledgedArchive(
          "spec",
          [cut],
          {
            update: Y.encodeStateAsUpdate(seed),
            receipt,
            publishedSeq: undefined,
          },
          NO_SESSION_RECORDS,
        ),
      ).toBeNull();
    });

    it("proves the cuts a record the server answered with names, one by one", () => {
      const { archive, afterFirst } = acknowledgedCuts();
      const proof = proveAcknowledgedArchive(
        "spec",
        archive,
        { update: seedHolding([]), receipt: undefined },
        readSessionRecords([afterFirst], undefined, undefined),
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
          NO_SESSION_RECORDS,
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
          NO_SESSION_RECORDS,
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
          NO_SESSION_RECORDS,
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
          NO_SESSION_RECORDS,
        );
        expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
          "cut-a": true,
          "cut-b": true,
        });
      });
    });
  });
});
