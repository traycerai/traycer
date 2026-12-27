import { expect, it } from "vitest";
import { projectionHasArtifactRecords } from "@/lib/registries/artifact-index-seam";

it("takes artifact rows from the whole-list projection before task mode is known", () => {
  expect(projectionHasArtifactRecords({ artifactRecordMode: null })).toBe(true);
});
