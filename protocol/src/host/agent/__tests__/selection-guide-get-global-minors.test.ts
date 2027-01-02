import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { decodeResponsePayload } from "@traycer/protocol/host-transport/remote/rpc-codec";

const METHOD = "agent.selectionGuide.getGlobal";
const line = hostRpcRegistry[METHOD];
const GUIDE = { content: "a guide", generatedDefaultContent: "default" };
const V10 = { major: 1, minor: 0 };
const V11 = { major: 1, minor: 1 };

describe("agent.selectionGuide.getGlobal versions", () => {
  it("parses 1.1 answers with true, false or no read-only field", () => {
    expect(line[1].latestMinor).toBe(1);
    const schema = line[1].versions[1].contract.responseSchema;
    for (const answer of [
      { ...GUIDE, readOnly: true },
      { ...GUIDE, readOnly: false },
      GUIDE,
    ]) {
      expect(schema.parse(answer)).toStrictEqual(answer);
    }
    expect(schema.safeParse({ ...GUIDE, readOnly: "yes" }).success).toBe(false);
  });

  it("keeps the 1.0 schema and upgrades its answer without adding a field", () => {
    const oldAnswer = line[1].versions[0].contract.responseSchema.parse({
      ...GUIDE,
      readOnly: true,
    });
    expect(oldAnswer).toStrictEqual(GUIDE);
    expect(
      decodeResponsePayload(line, V11, V10, oldAnswer, "req", METHOD),
    ).toStrictEqual(GUIDE);
  });
});
