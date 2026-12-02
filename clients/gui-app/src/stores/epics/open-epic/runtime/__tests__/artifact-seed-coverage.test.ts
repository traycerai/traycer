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
  seedContainsShownBody,
  seedCoversOutgoingBody,
  type ArtifactSeedRequirement,
} from "../artifact-seed-coverage";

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
        Y.encodeStateAsUpdate(seed),
        undefined,
      );
      expect(proofBefore?.cuts.get("cut-a")).toBe(false);
      write(seed, after, before);
      const proofAfter = proveAcknowledgedArchive(
        "spec",
        archive,
        Y.encodeStateAsUpdate(seed),
        undefined,
      );
      expect(proofAfter?.cuts.get("cut-a")).toBe(true);
      write(seed, layout("Different peer revision"), after);
      expect(
        proveAcknowledgedArchive(
          "spec",
          archive,
          Y.encodeStateAsUpdate(seed),
          undefined,
        ),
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
      expect(proveAcknowledgedArchive("spec", archive, seed, undefined)).toBe(
        null,
      );
      const proof = proveAcknowledgedArchive("spec", archive, seed, afterBoth);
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
        seedHolding(["tk1", "other window"]),
        afterFirst,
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
          seedHolding(["tk1", "tk2", "other window"]),
          { ...afterBoth, docGuid: "other-guid" },
        ),
      ).toBe(null);
    });

    it("keeps the structural answer and adds what the receipt proves", () => {
      const { archive, afterFirst } = acknowledgedCuts();
      // The seed is cut-a's local body exactly, so the structure finds cut-b
      // missing from it; the receipt agrees cut-a is held and adds nothing more.
      const proof = proveAcknowledgedArchive(
        "spec",
        archive,
        seedHolding(["tk1"]),
        afterFirst,
      );
      expect(Object.fromEntries(proof?.cuts ?? [])).toEqual({
        "cut-a": true,
        "cut-b": false,
      });
    });
  });
});

describe("a seed containing the shown body", () => {
  interface Block {
    readonly type?: "paragraph" | "heading";
    readonly text: string;
    readonly anchor?: string;
  }
  // Each block is a paragraph (or a level-1 heading) of plain text; `anchor`
  // puts a comment anchor on its first word.
  function bodyDoc(blocks: readonly Block[], clientId: number): Y.Doc {
    const doc = new Y.Doc();
    doc.clientID = clientId;
    const elements = blocks.map(({ type = "paragraph", text, anchor }) => {
      const element = new Y.XmlElement(type);
      if (type === "heading") element.setAttribute("level", "1");
      const content = new Y.XmlText(text);
      element.insert(0, [content]);
      return { element, content, text, anchor };
    });
    doc.getXmlFragment(artifactBodyFragmentName("spec")).insert(
      0,
      elements.map(({ element }) => element),
    );
    for (const { content, text, anchor } of elements) {
      if (anchor === undefined) continue;
      const firstWord = text.indexOf(" ");
      content.format(0, firstWord < 0 ? text.length : firstWord, {
        threadAnchor: { threadId: anchor },
      });
    }
    return doc;
  }
  function contains(shown: readonly Block[], seed: readonly Block[]): boolean {
    const shownDoc = bodyDoc(shown, 701);
    const seedDoc = bodyDoc(seed, 702);
    try {
      return seedContainsShownBody(
        {
          artifactId: "spec",
          sourceDocGuid: "shown-guid",
          receipt: null,
          coveredUpdate: Y.encodeStateAsUpdate(shownDoc),
        },
        Y.encodeStateAsUpdate(seedDoc),
      );
    } finally {
      shownDoc.destroy();
      seedDoc.destroy();
    }
  }

  it.each([
    {
      case: "a word typed at the end of the paragraph",
      shown: [{ text: "published words vts1" }],
      seed: [{ text: "published words vts1 vtr2" }],
    },
    {
      case: "a word typed inside the paragraph",
      shown: [{ text: "published vts1" }],
      seed: [{ text: "published words vts1" }],
    },
    {
      case: "a paragraph added",
      shown: [{ text: "published words" }],
      seed: [{ text: "published words" }, { text: "ts01" }],
    },
    {
      case: "the paragraph split in two",
      shown: [{ text: "published words" }],
      seed: [{ text: "published" }, { text: " words" }],
    },
    {
      case: "the same anchor kept",
      shown: [{ text: "published words", anchor: "thread-1" }],
      seed: [{ text: "published words vtr2", anchor: "thread-1" }],
    },
  ])("holds the shown body with $case", ({ shown, seed }) => {
    expect(contains(shown, seed)).toBe(true);
  });

  it.each([
    {
      case: "a shown word missing",
      shown: [{ text: "published words vts1" }],
      seed: [{ text: "published words" }],
    },
    {
      case: "the shown words reordered",
      shown: [{ text: "vts1 vtr1" }],
      seed: [{ text: "vtr1 vts1" }],
    },
    {
      case: "the shown anchor missing",
      shown: [{ text: "published words", anchor: "thread-1" }],
      seed: [{ text: "published words" }],
    },
    {
      case: "the shown text moved into a heading between two empty paragraphs",
      shown: [{ text: "shown" }],
      seed: [
        { text: "" },
        { type: "heading" as const, text: "shown" },
        { text: "" },
      ],
    },
    {
      case: "two shown paragraphs joined into one",
      shown: [{ text: "published" }, { text: "words" }],
      seed: [{ text: "publishedwords" }],
    },
    {
      case: "a shown paragraph turned into a heading",
      shown: [{ text: "published words" }],
      seed: [{ type: "heading" as const, text: "published words" }],
    },
  ])("does not hold the shown body with $case", ({ shown, seed }) => {
    expect(contains(shown, seed)).toBe(false);
  });

  // The stated limit: containment cannot see a deletion. A seed that still
  // holds a word the display had seen deleted holds everything shown.
  it("passes a seed that still holds a word the display had seen deleted", () => {
    expect(
      contains(
        [{ text: "published vts1" }],
        [{ text: "published words vts1" }],
      ),
    ).toBe(true);
  });
});
