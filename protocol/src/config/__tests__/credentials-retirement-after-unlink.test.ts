import { retirementFault } from "./credentials-retirement-fs.fixture";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { credentialsRetirementsPath } from "../credentials-retirements";
import { credentialAccountHash } from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
} from "./credentials-mutation-fixture";

describe("named sign-out after the credentials file is gone", () => {
  const fixture = credentialsMutationFixture();

  function makeStore() {
    return fixture.makeStore(async () => ({ kind: "network-error" }), 500, 15);
  }

  it("reports the sign-out as done and publishes its receipt on the next accepted write", async () => {
    const store = makeStore();
    await fixture.seedSignedIn(store);
    const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.journalPath = journalPath;
    retirementFault.journalRenames = 0;
    retirementFault.phase = "after-unlink";
    let removed = 0;
    try {
      const result = await store.signOutIfAccount({
        accountId: CREDS.user.id,
        expectedToken: CREDS.token,
        cancellation: null,
        signal: null,
        onRemoved: () => {
          removed += 1;
        },
        onDiscarded: () => undefined,
      });
      expect(result.kind).toBe("deleted");
      expect(removed).toBe(1);
    } finally {
      retirementFault.phase = "";
    }
    expect(existsSync(fixture.credentialsPath)).toBe(false);
    const hashA = credentialAccountHash(CREDS.user.id);
    expect(JSON.parse(readFileSync(journalPath, "utf8"))).toMatchObject({
      receipts: [],
      pending: { accountHash: hashA },
    });
    expect(JSON.parse(readFileSync(fixture.metaPath, "utf8"))).toMatchObject({
      pending: { op: "signOut" },
    });

    const other = { ...CREDS, user: { ...CREDS.user, id: "u2" } };
    expect((await makeStore().signIn(other, false, null)).outcome).toBe(
      "applied",
    );

    expect(JSON.parse(readFileSync(journalPath, "utf8"))).toMatchObject({
      receipts: [{ accountHash: hashA }],
      pending: null,
    });
    expect(readFileSync(journalPath, "utf8")).not.toContain(
      credentialAccountHash("u2"),
    );
    expect(JSON.parse(readFileSync(fixture.metaPath, "utf8"))).toMatchObject({
      pending: null,
    });
  });
});
