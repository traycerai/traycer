import {
  retirementFault,
  startRetirementFault,
  type RetirementIoStep,
} from "./credentials-retirement-fs.fixture";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { credentialsRetirementsPath } from "../credentials-retirements";
import { credentialAccountHash } from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
} from "./credentials-mutation-fixture";

export function testNamedSignOutIo(
  steps: readonly RetirementIoStep[],
  skip: boolean,
): void {
  describe.skipIf(skip)("named credential sign-out", () => {
    const fixture = credentialsMutationFixture();

    it.each(steps)(
      "keeps the receipt after a transient %s fault",
      async (step) => {
        const store = fixture.makeStore(
          async () => ({ kind: "network-error" }),
          500,
          15,
        );
        await fixture.seedSignedIn(store);
        const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
        retirementFault.metaPath = fixture.metaPath;
        retirementFault.journalPath = journalPath;
        const injected = startRetirementFault(step);
        try {
          const result = await store.signOutIfAccount({
            accountId: CREDS.user.id,
            expectedToken: CREDS.token,
            cancellation: null,
            signal: null,
            onRemoved: () => undefined,
            onDiscarded: () => undefined,
          });
          expect(injected.hit).toBe(true);
          expect(result).toMatchObject({
            kind: "deleted",
            accountRetirement: {
              accountHash: credentialAccountHash(CREDS.user.id),
            },
          });
          if (result.kind !== "deleted")
            throw new Error("Expected a completed sign-out");
          expect(existsSync(fixture.credentialsPath)).toBe(false);
          expect(JSON.parse(readFileSync(journalPath, "utf8"))).toEqual({
            receipts: [result.accountRetirement],
            evictedThrough: 0,
            pending: null,
          });
        } finally {
          retirementFault.transientWrite = null;
        }
      },
    );
  });
}
