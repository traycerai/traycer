import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  TEAM_TRANSFER_DISCLOSURE,
  TEAM_TRANSFER_DISCLOSURE_VERSION,
  TEAM_TRANSFER_SANDBOX_DISCLOSURE,
  TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION,
} from "../team-transfer-disclosure";

describe("team transfer disclosures", () => {
  it("gives a sandbox the v4 disclosure with the four lines in order", () => {
    expect(TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION).toBe(4);
    expect([...TEAM_TRANSFER_SANDBOX_DISCLOSURE]).toEqual([
      "The team's members can run work on this computer and access its files.",
      "Accounts signed in on this computer become usable by the team.",
      "Any Admin or Editor of the team can claim this computer as their own.",
      "Team members can start it, run work and see its files. Sign-ins made through Traycer end. The team pays for it from now on.",
    ]);
  });

  it("hashes the sandbox disclosure to the value authn compares", () => {
    const hash = createHash("sha256")
      .update(
        JSON.stringify({
          disclosureVersion: TEAM_TRANSFER_SANDBOX_DISCLOSURE_VERSION,
          disclosure: TEAM_TRANSFER_SANDBOX_DISCLOSURE,
        }),
      )
      .digest("hex");
    expect(hash).toBe(
      "1cadc01109c4207e5987a03064d0711df37fae83f825678499bcc67caff1a66a",
    );
  });

  it("leaves the computer disclosure at v3", () => {
    expect(TEAM_TRANSFER_DISCLOSURE_VERSION).toBe(3);
    expect([...TEAM_TRANSFER_DISCLOSURE]).toEqual([
      "The team's members can run work on this computer and access its files.",
      "Accounts signed in on this computer become usable by the team.",
      "Any Admin or Editor of the team can claim this computer as their own.",
    ]);
  });
});
