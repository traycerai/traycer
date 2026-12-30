import { upgradeResponseToVersion } from "@traycer/protocol/framework";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { describe, expect, it } from "vitest";

const cases = [
  ["epic.createArtifact", 2, { artifactId: "created" }],
  ["epic.deleteArtifact", 1, { deleted: true }],
  ["epic.renameArtifact", 1, { updated: true }],
  ["epic.reparentArtifact", 1, { updated: true }],
  ["epic.updateArtifactStatus", 1, { updated: true }],
] as const;

describe("artifact write sequence", () => {
  it.each(cases)(
    "%s carries the sequence only in its new minor",
    (method, minor, answer) => {
      const registry = hostRpcRegistry[method];
      expect(registry[1].latestMinor).toBe(minor);
      const minorLine = Object.values(registry[1].versions);
      const latest = minorLine.at(-1)?.contract;
      const frozen = minorLine.at(-2)?.contract;
      if (latest === undefined || frozen === undefined) {
        throw new Error("Expected current and legacy write contracts");
      }
      const committed = { ...answer, committedSeq: 42 };
      const unsequenced = { ...answer, committedSeq: null };
      expect(latest.responseSchema.parse(committed)).toEqual(committed);
      expect(latest.responseSchema.parse(unsequenced)).toEqual(unsequenced);
      expect(latest.responseSchema.safeParse(answer).success).toBe(false);
      expect(frozen.responseSchema.parse(committed)).toEqual(answer);
      for (const committedSeq of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
        expect(
          latest.responseSchema.safeParse({ ...answer, committedSeq }).success,
        ).toBe(false);
      }
      const upgraded =
        method === "epic.createArtifact"
          ? upgradeResponseToVersion(
              hostRpcRegistry[method],
              { major: 1, minor: 1 },
              { major: 1, minor: 2 },
              hostRpcRegistry[
                method
              ][1].versions[1].contract.responseSchema.parse(answer),
            )
          : upgradeResponseToVersion(
              hostRpcRegistry[method],
              { major: 1, minor: 0 },
              { major: 1, minor: 1 },
              hostRpcRegistry[
                method
              ][1].versions[0].contract.responseSchema.parse(answer),
            );
      expect(upgraded).toEqual(unsequenced);
    },
  );
});
