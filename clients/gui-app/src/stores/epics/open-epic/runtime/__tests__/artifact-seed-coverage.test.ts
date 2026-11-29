import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  compareArtifactSeedCoverage,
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
          receipt: null,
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
});
