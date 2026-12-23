import { describe, expect, it } from "vitest";
import { hostTokenNamesTeam } from "../jwt-exp";

function unsignedToken(payload: Readonly<Record<string, unknown>>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" }),
  ).toString("base64url");
  const claims = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${claims}.`;
}

describe("hostTokenNamesTeam", () => {
  it("recognizes a host token with a team claim", () => {
    expect(
      hostTokenNamesTeam(
        unsignedToken({ team: { id: "team-test", role: "editor" } }),
      ),
    ).toBe(true);
  });

  it("does not recognize a host token without a team claim", () => {
    expect(hostTokenNamesTeam(unsignedToken({ sharingGeneration: 2 }))).toBe(
      false,
    );
  });

  it("returns false for text that is not a token", () => {
    expect(hostTokenNamesTeam("not-a-token")).toBe(false);
  });
});
