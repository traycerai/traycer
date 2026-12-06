import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { credentialsRetirementsPath } from "../credentials-retirements";
import { credentialAccountHash } from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
} from "./credentials-mutation-fixture";

describe("the sign-out receipts journal", () => {
  const fixture = credentialsMutationFixture();

  function makeStore() {
    return fixture.makeStore(async () => ({ kind: "network-error" }), 500, 15);
  }

  function receiptsFor(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      accountHash: credentialAccountHash(`prior-account-${index}`),
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      epoch: index + 1,
    }));
  }

  function seedJournal(journal: object): string {
    const path = credentialsRetirementsPath(fixture.credentialsPath);
    writeFileSync(path, JSON.stringify(journal), { mode: 0o600 });
    return path;
  }

  it("adds a receipt per new account, drops none, and replaces an account's own receipt on its next sign-out", async () => {
    const prior = receiptsFor(70);
    const journalPath = seedJournal({
      receipts: prior,
      pending: null,
    });
    const store = makeStore();
    await fixture.seedSignedIn(store);
    const hash = credentialAccountHash(CREDS.user.id);
    const stored = () =>
      JSON.parse(readFileSync(journalPath, "utf8")) as {
        receipts: { accountHash: string; id: string; epoch: number }[];
      };

    expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
    const first = stored().receipts;
    expect(first.slice(0, 70)).toEqual(prior);
    expect(first).toHaveLength(71);
    expect(first[70]).toMatchObject({ accountHash: hash });

    await fixture.seedSignedIn(store);
    expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
    const second = stored().receipts;
    expect(second.slice(0, 70)).toEqual(prior);
    expect(second).toHaveLength(71);
    expect(second[70]?.accountHash).toBe(hash);
    expect(second[70]?.id).not.toBe(first[70]?.id);
    expect(second[70]?.epoch).toBeGreaterThan(first[70]?.epoch ?? Infinity);
  });

  it("reads a journal that carries a watermark from an unreleased build, keeps every receipt and writes no watermark", async () => {
    const prior = receiptsFor(3);
    const journalPath = seedJournal({
      receipts: prior,
      evictedThrough: 9,
      pending: null,
    });
    const store = makeStore();
    await fixture.seedSignedIn(store);

    expect(await store.readAccountRetirements(500)).toEqual({
      receipts: prior,
    });
    expect((await store.signOut(null, undefined)).outcome).toBe("deleted");

    const written = readFileSync(journalPath, "utf8");
    expect(written).not.toContain("evictedThrough");
    expect(JSON.parse(written).receipts).toEqual([
      ...prior,
      expect.objectContaining({
        accountHash: credentialAccountHash(CREDS.user.id),
      }),
    ]);
  });
});
