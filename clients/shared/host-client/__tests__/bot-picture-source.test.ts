import { describe, expect, it } from "vitest";
import { connectorBotPictureSourceSchema } from "@traycer/protocol/environment/connector-bot-picture";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { botPictureSourceOf } from "../bot-picture-source";

const APPEARANCE: ChatAppearance = {
  mark: { kind: "mascot", shape: "round" },
  color: "#6aa7f5",
  eyewear: "glasses",
  accessory: "crown",
  createdColor: "#112233",
};

describe("botPictureSourceOf", () => {
  it("names the same saved look the same way, whatever the order of its fields, and a missing optional field as null", async () => {
    const reordered: ChatAppearance = {
      createdColor: "#112233",
      accessory: "crown",
      eyewear: "glasses",
      color: "#6aa7f5",
      mark: { shape: "round", kind: "mascot" },
    };
    const { eyewear: _eyewear, ...withoutEyewear } = APPEARANCE;

    expect(await botPictureSourceOf(reordered)).toBe(
      await botPictureSourceOf(APPEARANCE),
    );
    expect(await botPictureSourceOf(withoutEyewear)).toBe(
      await botPictureSourceOf({ ...APPEARANCE, eyewear: null }),
    );
  });

  it.each<[string, ChatAppearance]>([
    ["colour", { ...APPEARANCE, color: "#f5a76a" }],
    ["shape", { ...APPEARANCE, mark: { kind: "mascot", shape: "square" } }],
    ["eyewear", { ...APPEARANCE, eyewear: "visor" }],
    ["accessory", { ...APPEARANCE, accessory: "cap" }],
    ["created colour", { ...APPEARANCE, createdColor: "#445566" }],
    ["mark", { ...APPEARANCE, mark: null }],
  ])("names a look with another %s differently", async (_field, changed) => {
    expect(await botPictureSourceOf(changed)).not.toBe(
      await botPictureSourceOf(APPEARANCE),
    );
  });

  it("answers a source the server takes, unpadded base64url of 43 characters", async () => {
    for (const appearance of [APPEARANCE, null]) {
      const source = await botPictureSourceOf(appearance);

      expect(connectorBotPictureSourceSchema.safeParse(source).success).toBe(
        true,
      );
      expect(source).toHaveLength(43);
    }
  });

  it("keeps the digest of the saved fields, so a change of algorithm fails here", async () => {
    // SHA-256 of ["v1","mascot","round","#6aa7f5","glasses","crown","#112233"].
    expect(await botPictureSourceOf(APPEARANCE)).toBe(
      "E_li3C15vTYrhf02g8a8TKfPxB22teQpK-QYvq8PHLI",
    );
    // SHA-256 of ["v1",null,null,null,null,null,null].
    expect(await botPictureSourceOf(null)).toBe(
      "4x9OBgeSfbihEQjnD2UH5gspXbBFBsTN-GPOqxlw-2g",
    );
  });
});
