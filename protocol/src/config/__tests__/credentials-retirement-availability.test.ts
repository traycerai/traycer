import { retirementFault } from "./credentials-retirement-fs.fixture";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withCredentialsLock } from "../credentials-lock";
import { CredentialsStoreUnavailableError } from "../credentials-mutation";
import { credentialsRetirementsPath } from "../credentials-retirements";
import { credentialAccountHash, runInitGate } from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
  isWindows,
} from "./credentials-mutation-fixture";

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn } = fixture;

  function makeStore() {
    return fixture.makeStore(async () => ({ kind: "network-error" }), 500, 15);
  }

  it.each(["scan", "stage"] as const)(
    "does not continue with core logout after an uncoded %s error",
    async (phase) => {
      const store = makeStore();
      await seedSignedIn(store);
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.uncodedFailure = phase;
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe(
          "commit-failed",
        );
        expect(await store.read()).toEqual(CREDS);
      } finally {
        retirementFault.uncodedFailure = null;
      }
      expect((await store.readAccountRetirements(500)).receipts).toEqual([]);
    },
  );

  it.each(["missing", "rolled back"] as const)(
    "fences a lost retirement proof before unrelated writes to a %s core",
    async (damage) => {
      const store = makeStore();
      await seedSignedIn(store);
      const priorCore = readFileSync(fixture.metaPath, "utf8");
      const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
      retirementFault.credentialsPath = fixture.credentialsPath;
      retirementFault.journalPath = journalPath;
      retirementFault.phase = "unlink";
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe(
          "commit-failed",
        );
      } finally {
        retirementFault.phase = "";
      }
      if (damage === "missing") rmSync(fixture.metaPath);
      else writeFileSync(fixture.metaPath, priorCore);
      const unresolved = readFileSync(journalPath, "utf8");
      const next = makeStore();
      const successor = { ...CREDS, token: "unrelated-sign-in" };
      if (damage === "missing") {
        retirementFault.phase = "journal";
        try {
          expect(
            await runInitGate({
              paths: {
                credentialsPath: fixture.credentialsPath,
                metaPath: fixture.metaPath,
              },
              lockPath: fixture.lockPath,
              waitMs: 500,
              pollIntervalMs: 15,
            }),
          ).toBe("ready");
          expect(await next.read()).toEqual(CREDS);
          await expect(
            next.signIn(successor, false, null),
          ).rejects.toBeInstanceOf(CredentialsStoreUnavailableError);
          expect(await next.read()).toEqual(CREDS);
          expect(existsSync(fixture.metaPath)).toBe(false);
          expect(readFileSync(journalPath, "utf8")).toBe(unresolved);
        } finally {
          retirementFault.phase = "";
        }
      }
      expect((await next.signIn(successor, false, null)).outcome).toBe(
        "applied",
      );
      expect((await next.signIn(successor, false, null)).outcome).toBe(
        "applied",
      );
      expect((await next.signIn(successor, false, null)).outcome).toBe(
        "applied",
      );
      await expect(makeStore().readAccountRetirements(500)).rejects.toThrow(
        "unresolved",
      );
      expect(await next.read()).toEqual(successor);
    },
  );

  it.each(["writable", "unwritable"] as const)(
    "keeps auth usable with a malformed, %s retirement journal",
    async (writability) => {
      const store = makeStore();
      await seedSignedIn(store);
      const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
      writeFileSync(journalPath, "{");
      const successor = { ...CREDS, token: "successor-with-damaged-journal" };
      expect((await store.signIn(successor, false, null)).outcome).toBe(
        "applied",
      );
      expect(await store.read()).toEqual(successor);
      await expect(store.readAccountRetirements(500)).rejects.toThrow(
        "unreadable",
      );

      if (writability === "unwritable") {
        retirementFault.journalPath = journalPath;
        retirementFault.phase = "journal";
        try {
          expect((await store.signOut(null, undefined)).outcome).toBe(
            "deleted",
          );
          expect(await store.read()).toBeNull();
          await expect(store.readAccountRetirements(500)).rejects.toThrow(
            "unreadable",
          );
        } finally {
          retirementFault.phase = "";
        }
        expect((await store.signIn(successor, false, null)).outcome).toBe(
          "applied",
        );
      }
      expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
      const history = await store.readAccountRetirements(500);
      expect(history).toEqual({
        receipts: [
          expect.objectContaining({
            accountHash: credentialAccountHash(successor.user.id),
          }),
        ],
        evictedThrough: 0,
      });
    },
  );

  it("keeps an intact journal and its watermark when another account signs out during a read fault", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
    writeFileSync(
      journalPath,
      JSON.stringify({ receipts: [], evictedThrough: 1, pending: null }),
    );
    expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
    const prior = await store.readAccountRetirements(500);
    expect(prior.evictedThrough).toBe(1);
    expect(prior.receipts).toHaveLength(1);
    const other = {
      ...CREDS,
      token: "other-token",
      user: { ...CREDS.user, id: "other-user" },
    };
    expect((await store.signIn(other, false, null)).outcome).toBe("applied");
    const bytes = readFileSync(journalPath, "utf8");
    retirementFault.journalPath = journalPath;
    retirementFault.journalReadFails = true;
    try {
      await expect(store.readAccountRetirements(500)).rejects.toThrow(
        "unreadable",
      );
      expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
      expect(await store.read()).toBeNull();
      expect(readFileSync(journalPath, "utf8")).toBe(bytes);
    } finally {
      retirementFault.journalReadFails = false;
    }
    expect(await makeStore().readAccountRetirements(500)).toEqual(prior);
  });

  it("recovers a published core sign-out on startup with an unreadable journal", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.phase = "unlink";
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe(
        "commit-failed",
      );
      expect(await store.read()).toEqual(CREDS);
    } finally {
      retirementFault.phase = "";
    }
    writeFileSync(credentialsRetirementsPath(fixture.credentialsPath), "{");
    expect(
      await runInitGate({
        paths: {
          credentialsPath: fixture.credentialsPath,
          metaPath: fixture.metaPath,
        },
        lockPath: fixture.lockPath,
        waitMs: 500,
        pollIntervalMs: 15,
      }),
    ).toBe("ready");
    expect(await makeStore().read()).toBeNull();
    await expect(store.readAccountRetirements(500)).rejects.toThrow(
      "unreadable",
    );
  });

  it.skipIf(isWindows)(
    "keeps a durably abandoned prepare cleared when stage cleanup cannot sync",
    async () => {
      const store = makeStore();
      await seedSignedIn(store);
      const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.journalPath = journalPath;
      retirementFault.phase = "prepare";
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe(
          "disk-full",
        );
      } finally {
        retirementFault.phase = "";
      }
      const successor = { ...CREDS, token: "after-abandoned-prepare" };
      retirementFault.abandonedStage = false;
      retirementFault.failAbandonedStageSync = true;
      try {
        expect((await store.signIn(successor, false, null)).outcome).toBe(
          "applied",
        );
        expect(retirementFault.failAbandonedStageSync).toBe(false);
      } finally {
        retirementFault.failAbandonedStageSync = false;
      }
      expect(JSON.parse(readFileSync(journalPath, "utf8"))).toEqual({
        receipts: [],
        evictedThrough: 0,
        pending: null,
      });
      expect(await store.read()).toEqual(successor);
    },
  );

  it("recovers an interrupted conditional undo at startup with an older unavailable retirement", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
    const priorCore = readFileSync(fixture.metaPath, "utf8");
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.phase = "unlink";
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe(
        "commit-failed",
      );
    } finally {
      retirementFault.phase = "";
    }
    writeFileSync(fixture.metaPath, priorCore);
    const successor = { ...CREDS, token: "cancelled-after-core-rollback" };
    expect((await store.signIn(successor, false, null)).outcome).toBe(
      "applied",
    );
    const unavailable = readFileSync(journalPath, "utf8");
    expect(JSON.parse(unavailable)).toMatchObject({
      receipts: [],
      pending: { unavailable: true },
    });
    retirementFault.phase = "unlink";
    try {
      expect(
        await store.signOutIfAccount({
          accountId: successor.user.id,
          expectedToken: successor.token,
          cancellation: () => ({
            owner: {
              accountId: successor.user.id,
              token: successor.token,
              legacyEmail: successor.user.email,
            },
            save: null,
          }),
          signal: null,
          onRemoved: () => undefined,
          onDiscarded: () => undefined,
        }),
      ).toEqual({ kind: "failed" });
    } finally {
      retirementFault.phase = "";
    }
    expect(existsSync(fixture.credentialsPath)).toBe(true);
    expect(
      await runInitGate({
        paths: {
          credentialsPath: fixture.credentialsPath,
          metaPath: fixture.metaPath,
        },
        lockPath: fixture.lockPath,
        waitMs: 500,
        pollIntervalMs: 15,
      }),
    ).toBe("ready");
    expect(existsSync(fixture.credentialsPath)).toBe(false);
    expect(await makeStore().read()).toBeNull();
    expect(readFileSync(journalPath, "utf8")).toBe(unavailable);
  });

  it("uses the credential reserve when creating its publication stage hits ENOSPC", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    writeFileSync(fixture.credentialsPath + ".reserve.0", "fixture reserve");
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.stageSpaceFailures = 0;
    retirementFault.rejectStageUntilReserveReleased = true;
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
      expect(retirementFault.stageSpaceFailures).toBe(1);
      expect(existsSync(fixture.credentialsPath + ".reserve.0")).toBe(false);
    } finally {
      retirementFault.rejectStageUntilReserveReleased = false;
    }
    expect((await store.readAccountRetirements(500)).receipts).toHaveLength(1);
  });

  it("defers retirement evidence during a concurrent credential write", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    const result = await withCredentialsLock(
      {
        lockPath: fixture.lockPath,
        reason: "other writer",
        waitMs: 500,
        pollIntervalMs: 10,
        signal: null,
      },
      async () => {
        const observation = await store.observe(null);
        expect(observation.kind).toBe("present");
        expect(observation.retirementReadDeferred).toBe(true);
        expect(observation.retirementHistory).toBeUndefined();
      },
    );
    expect(result.acquired).toBe(true);
  });
});
