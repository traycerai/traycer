import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "../../registry";
import { GET_ARTIFACT_TITLES_MAX } from "../artifact-titles";

const { contract } = hostRpcRegistry["epic.getArtifactTitles"][1].versions[0];

function requestNaming(count: number): unknown {
  return {
    artifacts: Array.from({ length: count }, (_, index) => ({
      epicId: "epic-1",
      artifactId: `artifact-${index}`,
    })),
  };
}

function answerTitled(title: string | null): unknown {
  return {
    titles: [{ epicId: "epic-1", artifactId: "artifact-1", title }],
  };
}

describe("epic.getArtifactTitles contract", () => {
  it("takes from one artifact up to fifty in a call", () => {
    const accepts = (count: number): boolean =>
      contract.requestSchema.safeParse(requestNaming(count)).success;

    expect(GET_ARTIFACT_TITLES_MAX).toBe(50);
    expect(accepts(0)).toBe(false);
    expect(accepts(GET_ARTIFACT_TITLES_MAX)).toBe(true);
    expect(accepts(GET_ARTIFACT_TITLES_MAX + 1)).toBe(false);
  });

  it("answers no title as null, never as an empty string", () => {
    expect(contract.responseSchema.safeParse(answerTitled("")).success).toBe(
      false,
    );
    expect(contract.responseSchema.safeParse(answerTitled(null)).success).toBe(
      true,
    );
  });
});
