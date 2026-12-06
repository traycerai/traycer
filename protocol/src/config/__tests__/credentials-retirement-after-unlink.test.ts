import { retirementFault } from "./credentials-retirement-fs.fixture";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { credentialsRetirementsPath } from "../credentials-retirements";
import { quarantinePath } from "../credentials-mutation";
import {
  credentialAccountHash,
  credentialsSignOutGeneration,
} from "../credentials-wal";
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
  function arm(phase: typeof retirementFault.phase): void {
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.journalPath = credentialsRetirementsPath(
      fixture.credentialsPath,
    );
    retirementFault.journalRenames = 0;
    retirementFault.phase = phase;
  }

  const readCore = () =>
    JSON.parse(readFileSync(fixture.metaPath, "utf8")) as {
      epoch: number;
      lastMutation: string;
      pending: { op: string } | null;
    };

  it("reports a retried sign-out as done when the recovery's finalize fails after its delete", async () => {
    const store = makeStore();
    await fixture.seedSignedIn(store);
    arm("unlink");
    try {
      expect((await store.signOut(null, CREDS.token)).outcome).toBe(
        "commit-failed",
      );
    } finally {
      retirementFault.phase = "";
    }
    expect(existsSync(fixture.credentialsPath)).toBe(true);
    expect(readCore().pending).toMatchObject({ op: "signOut" });

    arm("finalize");
    try {
      expect((await store.signOut(null, CREDS.token)).outcome).toBe(
        "superseded",
      );
    } finally {
      retirementFault.phase = "";
    }
    expect(existsSync(fixture.credentialsPath)).toBe(false);
    expect(readCore().pending).toMatchObject({ op: "signOut" });
  });

  it("lands the recovered sign-out's tombstone with the next sign-in", async () => {
    const store = makeStore();
    await fixture.seedSignedIn(store);
    const seeded = readCore();
    arm("unlink");
    try {
      expect((await store.signOut(null, CREDS.token)).outcome).toBe(
        "commit-failed",
      );
    } finally {
      retirementFault.phase = "";
    }

    arm("finalize-once");
    const other = { ...CREDS, user: { ...CREDS.user, id: "u2" } };
    try {
      expect((await makeStore().signIn(other, false, null)).outcome).toBe(
        "applied",
      );
    } finally {
      retirementFault.phase = "";
    }

    const core = readCore();
    expect(core).toMatchObject({ pending: null, lastMutation: "signIn" });
    expect(credentialsSignOutGeneration(core.epoch)).toBeGreaterThan(
      credentialsSignOutGeneration(seeded.epoch),
    );
    const journal = readFileSync(
      credentialsRetirementsPath(fixture.credentialsPath),
      "utf8",
    );
    expect(JSON.parse(journal)).toMatchObject({
      receipts: [{ accountHash: credentialAccountHash(CREDS.user.id) }],
      pending: null,
    });
    expect(journal).not.toContain(credentialAccountHash("u2"));
  });

  it("reports an undo sign-out as deleted and drains the quarantine later when its rewrite fails", async () => {
    const store = makeStore();
    await fixture.seedSignedIn(store);
    const digest = (token: string) =>
      createHash("sha256").update(token, "utf8").digest("hex");
    const qPath = quarantinePath(fixture.credentialsPath);
    writeFileSync(
      qPath,
      JSON.stringify({ tokenDigests: [digest(CREDS.token), digest("other")] }),
    );
    arm("quarantine");
    const drained = Promise.withResolvers<void>();
    retirementFault.onQuarantineUnlinked = drained.resolve;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect((await store.signOutIfToken(CREDS.token, null)).outcome).toBe(
        "deleted",
      );
      expect(existsSync(fixture.credentialsPath)).toBe(false);
      expect(existsSync(qPath)).toBe(true);

      retirementFault.phase = "";
      await vi.advanceTimersByTimeAsync(60_000);
      await drained.promise;
      expect(existsSync(qPath)).toBe(false);
    } finally {
      vi.useRealTimers();
      retirementFault.phase = "";
      retirementFault.onQuarantineUnlinked = null;
    }
  });

  it("reports a sign-out as deleted when a non-disk-full fault outlasts every finalize attempt", async () => {
    const store = makeStore();
    await fixture.seedSignedIn(store);
    arm("finalize-eio");
    try {
      expect((await store.signOut(null, CREDS.token)).outcome).toBe("deleted");
    } finally {
      retirementFault.phase = "";
    }
    expect(existsSync(fixture.credentialsPath)).toBe(false);
    expect(readCore().pending).toMatchObject({ op: "signOut" });
  });
});
