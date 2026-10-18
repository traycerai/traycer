/**
 * Artifact image blocks: the GUI reader against the shared agreement fixture.
 *
 * The host's markdown reader runs the same fixture rows in the internal repo.
 * Both must store the block tree the fixture records, so an image inside a
 * list item, a table cell or a run of text reaches every peer in one shape.
 */
import { describe, expect, it } from "vitest";
import { artifactDocumentBundle } from "@/editor-core";
import {
  parseAgreementFixture,
  projectArtifactBlocks,
} from "../../../../protocol/src/common/__tests__/artifact-image-blocks-projection";
import agreementFixtureJson from "../../../../protocol/src/common/__tests__/__fixtures__/artifact-image-blocks-agreement.json";

const rows = parseAgreementFixture(agreementFixtureJson);

describe("artifactDocumentBundle.markdown.parse image blocks", () => {
  it("has fixture rows to run", () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  describe.each(rows)("$name", (row) => {
    it("reads to the fixture's block tree", () => {
      const doc = artifactDocumentBundle.markdown.parse(row.markdown);
      expect(projectArtifactBlocks(doc)).toEqual(row.blocks);
    });

    it("reads to a document the GUI schema accepts", () => {
      const doc = artifactDocumentBundle.markdown.parse(row.markdown);
      expect(() =>
        artifactDocumentBundle.schema.nodeFromJSON(doc).check(),
      ).not.toThrow();
    });
  });

  it("shows why the lift exists: the raw manager parse of a list item image is invalid", () => {
    const markdown = "- ![a](images/a.png)";
    expect(() =>
      artifactDocumentBundle.schema
        .nodeFromJSON(artifactDocumentBundle.markdownManager.parse(markdown))
        .check(),
    ).toThrow();
  });
});
