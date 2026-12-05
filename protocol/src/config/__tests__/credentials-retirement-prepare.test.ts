import {
  retirementFault,
  startRetirementFault,
} from "./credentials-retirement-fs.fixture";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { type CredentialsMutationStore } from "../credentials-mutation";
import { credentialsRetirementsPath } from "../credentials-retirements";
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

  async function stopBeforePreparePublished(
    store: CredentialsMutationStore,
  ): Promise<string> {
    await seedSignedIn(store);
    const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.journalPath = journalPath;
    retirementFault.phase = "prepare-blocked";
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe(
        "commit-failed",
      );
    } finally {
      retirementFault.phase = "";
    }
    return journalPath;
  }

  it("leaves an existing prepare stage untouched when its name collides", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    const prior = "existing owner-only prepare stage";
    let collidedPath = "";
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.beforeStageOpen = (path) => {
      // The locked orphan scan has already run. Put the collision at the
      // actual stage creation so it must be rejected by the file open.
      collidedPath = path;
      writeFileSync(path, prior, { flag: "wx", mode: 0o600 });
    };
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
    } finally {
      retirementFault.beforeStageOpen = null;
    }
    expect(readFileSync(collidedPath, "utf8")).toBe(prior);
    if (!isWindows) expect(statSync(collidedPath).mode & 0o777).toBe(0o600);
    expect(
      existsSync(credentialsRetirementsPath(fixture.credentialsPath)),
    ).toBe(false);
    expect(await store.read()).toBeNull();
  });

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

  it("preserves the stage and pending intent when clearing the journal fails", async () => {
    const store = makeStore();
    const journalPath = await stopBeforePreparePublished(store);
    const prior = readFileSync(journalPath, "utf8");
    const prefix = basename(fixture.metaPath) + ".retirement-";
    const [stage] = readdirSync(fixture.workDir).filter((name) =>
      name.startsWith(prefix),
    );
    if (stage === undefined) throw new Error("Missing unpublished stage");
    expect(JSON.parse(prior)).toMatchObject({
      pending: { id: stage.slice(prefix.length) },
      receipts: [],
    });
    const stagePath = join(fixture.workDir, stage);
    const stageBytes = readFileSync(stagePath, "utf8");
    const successor = { ...CREDS, token: "after-retirement-clear-fault" };
    retirementFault.phase = "journal";
    try {
      const signIn = await store
        .signIn(successor, false, null)
        .catch((error: unknown) => error);
      expect(readFileSync(journalPath, "utf8")).toBe(prior);
      expect(readFileSync(stagePath, "utf8")).toBe(stageBytes);
      expect(signIn).toMatchObject({ outcome: "applied" });
      expect(await store.read()).toEqual(successor);
    } finally {
      retirementFault.phase = "";
    }
  });

  it.each(["stage stat", "intent replace", "stage unlink"] as const)(
    "abandons a failed prepare despite a transient %s fault",
    async (step) => {
      const store = makeStore();
      const journalPath = await stopBeforePreparePublished(store);
      const successor = { ...CREDS, token: "after-abandonment" };
      const injected = startRetirementFault(step);
      try {
        expect((await store.signIn(successor, false, null)).outcome).toBe(
          "applied",
        );
        expect(injected.hit).toBe(true);
        expect(
          readdirSync(fixture.workDir).some((name) =>
            name.includes(".retirement-"),
          ),
        ).toBe(false);
        expect(JSON.parse(readFileSync(journalPath, "utf8"))).toEqual({
          receipts: [],
          evictedThrough: 0,
          pending: null,
        });
      } finally {
        retirementFault.transientWrite = null;
      }
    },
  );

  it.skipIf(isWindows)(
    "keeps a durably abandoned prepare cleared when stage cleanup cannot sync",
    async () => {
      const store = makeStore();
      const journalPath = await stopBeforePreparePublished(store);
      const successor = { ...CREDS, token: "after-abandoned-prepare" };
      retirementFault.abandonedStage = false;
      retirementFault.abandonedStageSyncFailures = 0;
      retirementFault.failAbandonedStageSync = true;
      try {
        expect((await store.signIn(successor, false, null)).outcome).toBe(
          "applied",
        );
        expect(retirementFault.abandonedStageSyncFailures).toBeGreaterThan(0);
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
});
