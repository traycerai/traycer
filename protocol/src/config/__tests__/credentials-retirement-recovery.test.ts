import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  deleteCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import { withCredentialsLock } from "../credentials-lock";
import { CredentialsStoreUnavailableError } from "../credentials-mutation";
import { isCredentialsReserveComplete } from "../credentials-reserve";
import { credentialsRetirementsPath } from "../credentials-retirements";
import {
  credentialAccountHash,
  readSidecar,
  runInitGate,
  writeSidecarState,
} from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
  isWindows,
} from "./credentials-mutation-fixture";

vi.hoisted(() => {
  vi.resetModules();
});

const retirementFault = vi.hoisted(() => ({
  phase: "" as
    | ""
    | "journal"
    | "prepare"
    | "prepare-io"
    | "unlink"
    | "finalize"
    | "promotion",
  credentialsPath: "",
  metaPath: "",
  journalPath: "",
  journalRenames: 0,
  failPromotionSync: false,
  journalReadFails: false,
  uncodedFailure: null as "scan" | "stage" | null,
  reserveRelease: null as {
    lockPath: string;
    complete: () => Promise<void>;
  } | null,
  reportMalformedAfterUnlink: false,
  rejectStageUntilReserveReleased: false,
  stageSpaceFailures: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn((...args: Parameters<typeof actual.readdir>) =>
      retirementFault.uncodedFailure === "scan" &&
      String(args[0]) === dirname(retirementFault.metaPath)
        ? Promise.reject(new Error("internal scan failure"))
        : actual.readdir(...args),
    ),
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
      const path = String(args[0]);
      if (
        retirementFault.journalReadFails &&
        path === retirementFault.journalPath
      )
        return Promise.reject(
          Object.assign(new Error("journal read denied"), { code: "EACCES" }),
        );
      return retirementFault.reportMalformedAfterUnlink &&
        path === retirementFault.credentialsPath &&
        !existsSync(path)
        ? Promise.resolve("{")
        : actual.readFile(...args);
    }),
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);
      if (
        retirementFault.rejectStageUntilReserveReleased &&
        path.startsWith(retirementFault.metaPath + ".retirement-") &&
        existsSync(retirementFault.credentialsPath + ".reserve.0")
      ) {
        retirementFault.stageSpaceFailures += 1;
        throw Object.assign(new Error("staging disk is full"), {
          code: "ENOSPC",
        });
      }
      const handle = await actual.open(...args);
      if (
        retirementFault.failPromotionSync &&
        retirementFault.journalRenames >= 2 &&
        path === dirname(retirementFault.metaPath)
      ) {
        vi.spyOn(handle, "sync").mockRejectedValue(
          Object.assign(new Error("directory sync failed"), { code: "EIO" }),
        );
      }
      return handle;
    },
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      if (
        retirementFault.phase === "unlink" &&
        String(path) === retirementFault.credentialsPath
      )
        throw Object.assign(new Error("test unlink fault"), { code: "EACCES" });
      await actual.unlink(path);
      const release = retirementFault.reserveRelease;
      if (release !== null && String(path) === release.lockPath)
        await release.complete();
    }),
    rename: vi.fn((...args: Parameters<typeof actual.rename>) => {
      const [src, dst] = args.map(String);
      if (
        retirementFault.uncodedFailure === "stage" &&
        dst === retirementFault.metaPath &&
        src.includes(".retirement-")
      )
        throw new Error("internal stage publication failure");
      if (
        (retirementFault.phase !== "" || retirementFault.failPromotionSync) &&
        dst === retirementFault.journalPath
      )
        retirementFault.journalRenames += 1;
      if (
        (retirementFault.phase === "journal" &&
          dst === retirementFault.journalPath) ||
        (retirementFault.phase === "prepare" &&
          dst === retirementFault.metaPath) ||
        (retirementFault.phase === "prepare-io" &&
          dst === retirementFault.metaPath &&
          src.includes(".retirement-")) ||
        (retirementFault.phase === "finalize" &&
          dst === retirementFault.metaPath &&
          !src.includes(".retirement-")) ||
        (retirementFault.phase === "promotion" &&
          dst === retirementFault.journalPath &&
          retirementFault.journalRenames > 1)
      )
        return Promise.reject(
          Object.assign(new Error("test retirement write fault"), {
            code: "ENOSPC",
          }),
        );
      return actual.rename(...args);
    }),
  };
});

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn } = fixture;

  function makeStore() {
    return fixture.makeStore(async () => ({ kind: "network-error" }), 500, 15);
  }

  // Released stores recover the pending core delete before writing a successor
  // and write only the four core fields. Rotation alone keeps the settled epoch.
  async function releasedWrite(
    next: StoredCredentials,
    replace: boolean,
  ): Promise<void> {
    const result = await withCredentialsLock(
      {
        lockPath: fixture.lockPath,
        reason: "released writer",
        waitMs: 500,
        pollIntervalMs: 10,
        signal: null,
      },
      async () => {
        const core = await readSidecar(fixture.metaPath);
        if (core.kind !== "present") throw new Error("Missing core WAL");
        const { state } = core;
        let epoch = state.epoch;
        if (state.pending?.op === "signOut") {
          await deleteCredentialsFile(fixture.credentialsPath);
          epoch = state.pending.nextEpoch;
          await writeSidecarState(fixture.metaPath, {
            epoch,
            lastMutation: "signOut",
            mtimeFloorMs: state.pending.floorCandidate,
            pending: null,
          });
        }
        const { mtimeMs } = await writeCredentialsFile(
          fixture.credentialsPath,
          next,
          state.mtimeFloorMs,
        );
        await writeSidecarState(fixture.metaPath, {
          epoch: epoch + (replace ? 1 : 0),
          lastMutation: replace ? "signIn" : "rotate",
          mtimeFloorMs: mtimeMs,
          pending: null,
        });
      },
    );
    expect(result.acquired).toBe(true);
  }

  it.each([
    ["journal", false],
    ["prepare-replacement", false],
    ["prepare-rotation", false],
    ["prepare-io", false],
    ["unlink", true],
    ["finalize", true],
    ["promotion", true],
    ["", true],
  ] as const)(
    "reconciles a released writer after the named sign-out's %s boundary",
    async (phase, completed) => {
      const store = makeStore();
      await seedSignedIn(store);
      if (phase === "prepare-replacement") {
        const core = await readSidecar(fixture.metaPath);
        if (core.kind !== "present") throw new Error("Missing core WAL");
        await writeSidecarState(fixture.metaPath, {
          ...core.state,
          epoch: 2 ** 24 - 1,
        });
      }
      retirementFault.credentialsPath = fixture.credentialsPath;
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.journalPath = credentialsRetirementsPath(
        fixture.credentialsPath,
      );
      retirementFault.journalRenames = 0;
      const prepareFailed =
        phase === "prepare-replacement" || phase === "prepare-rotation";
      retirementFault.phase = prepareFailed ? "prepare" : phase;
      try {
        const result = await store.signOut(null, undefined);
        expect(result.outcome).toBe(
          prepareFailed || phase === "finalize"
            ? "disk-full"
            : phase === "unlink"
              ? "commit-failed"
              : "deleted",
        );
      } finally {
        retirementFault.phase = "";
      }
      const hasStage = readdirSync(fixture.workDir).some((name) =>
        name.includes(".retirement-"),
      );
      expect(hasStage).toBe(
        phase === "journal" || phase === "prepare-io" || prepareFailed,
      );
      if (phase === "unlink") {
        await expect(store.readAccountRetirements(500)).rejects.toThrow(
          "unresolved",
        );
        expect(await store.read()).toEqual(CREDS);
      }
      const successor = { ...CREDS, token: "released-successor" };
      // A failed prepare must stay unproved even when the released replacement
      // advances the core past the intended sign-out epoch.
      await releasedWrite(successor, phase !== "prepare-rotation");
      if (phase === "prepare-replacement") await releasedWrite(successor, true);
      const restarted = makeStore();
      expect(await restarted.readAccountRetirements(500)).toEqual({
        receipts: completed
          ? [
              expect.objectContaining({
                accountHash: credentialAccountHash(CREDS.user.id),
              }),
            ]
          : [],
        evictedThrough: 0,
      });
      expect((await restarted.read())?.token).toBe(successor.token);
      expect(
        readdirSync(fixture.workDir).some((name) =>
          name.includes(".retirement-"),
        ),
      ).toBe(false);
    },
  );

  it.each(["malformed", "missing", "rollback"] as const)(
    "holds a published retirement with %s core evidence",
    async (damage) => {
      const store = makeStore();
      await seedSignedIn(store);
      const before = readFileSync(fixture.metaPath, "utf8");
      retirementFault.credentialsPath = fixture.credentialsPath;
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.journalPath = credentialsRetirementsPath(
        fixture.credentialsPath,
      );
      retirementFault.journalRenames = 0;
      retirementFault.phase = "finalize";
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe(
          "disk-full",
        );
      } finally {
        retirementFault.phase = "";
      }
      const published = readFileSync(fixture.metaPath, "utf8");
      // A valid pending core and explicit absence are needed on this path.
      writeFileSync(fixture.credentialsPath, "{");
      await expect(store.readAccountRetirements(500)).rejects.toThrow(
        "unresolved",
      );
      rmSync(fixture.credentialsPath);
      if (damage === "missing") rmSync(fixture.metaPath);
      else
        writeFileSync(fixture.metaPath, damage === "malformed" ? "{" : before);
      const restarted = makeStore();
      await expect(restarted.readAccountRetirements(500)).rejects.toThrow(
        "unresolved",
      );
      writeFileSync(fixture.metaPath, published);
      expect((await restarted.readAccountRetirements(500)).receipts).toEqual([
        expect.objectContaining({
          accountHash: credentialAccountHash(CREDS.user.id),
        }),
      ]);
    },
  );

  it.each(["before", "after"] as const)(
    "reconciles a published prepare with a released writer %s the second current writer",
    async (handoff) => {
      const store = makeStore();
      await seedSignedIn(store);
      retirementFault.credentialsPath = fixture.credentialsPath;
      retirementFault.phase = "unlink";
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe(
          "commit-failed",
        );
      } finally {
        retirementFault.phase = "";
      }
      const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
      const prepared: unknown = JSON.parse(readFileSync(journalPath, "utf8"));
      if (
        prepared === null ||
        typeof prepared !== "object" ||
        !("pending" in prepared)
      )
        throw new Error("Missing journal intent");
      expect(prepared.pending).toMatchObject({
        accountHash: credentialAccountHash(CREDS.user.id),
        id: expect.any(String),
      });
      const successor = { ...CREDS, token: "current-successor" };
      const released = { ...CREDS, token: "released-successor" };
      if (handoff === "before") await releasedWrite(released, true);
      const next = makeStore();
      expect((await next.signIn(successor, false, null)).outcome).toBe(
        "applied",
      );
      expect(JSON.parse(readFileSync(journalPath, "utf8"))).toEqual({
        receipts: [prepared.pending],
        evictedThrough: 0,
        pending: null,
      });
      if (handoff === "after") await releasedWrite(released, false);
      expect((await next.readAccountRetirements(500)).receipts).toEqual([
        expect.objectContaining({
          accountHash: credentialAccountHash(CREDS.user.id),
        }),
      ]);
      expect(await next.read()).toEqual(
        handoff === "before" ? successor : released,
      );
    },
  );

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

  it("does not return a receipt before the journal can prove a completed removal", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.reportMalformedAfterUnlink = true;
    const onRemoved = vi.fn();
    try {
      expect(
        await store.signOutIfAccount({
          accountId: CREDS.user.id,
          expectedToken: CREDS.token,
          cancellation: null,
          signal: null,
          onRemoved,
          onDiscarded: () => undefined,
        }),
      ).toMatchObject({ kind: "deleted", accountId: CREDS.user.id });
      expect(onRemoved).toHaveBeenCalledOnce();
      expect(onRemoved.mock.calls[0][0]).not.toHaveProperty(
        "accountRetirement",
      );
      expect(existsSync(fixture.credentialsPath)).toBe(false);
      await expect(store.readAccountRetirements(500)).rejects.toThrow(
        "unresolved",
      );
    } finally {
      retirementFault.reportMalformedAfterUnlink = false;
    }
    expect(
      (await makeStore().readAccountRetirements(500)).receipts,
    ).toHaveLength(1);
  });

  it.skipIf(isWindows)(
    "publishes one receipt after a later holder proves the unlink and syncs the journal",
    async () => {
      // A complete reserve takes no credential lock on subsequent store writes.
      const reserveReady = Promise.withResolvers<void>();
      retirementFault.reserveRelease = {
        lockPath: fixture.lockPath,
        complete: async () => {
          if (await isCredentialsReserveComplete(fixture.credentialsPath))
            reserveReady.resolve();
        },
      };
      const store = makeStore();
      try {
        await seedSignedIn(store);
        await reserveReady.promise;
      } finally {
        retirementFault.reserveRelease = null;
      }
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.journalPath = credentialsRetirementsPath(
        fixture.credentialsPath,
      );
      retirementFault.journalRenames = 0;
      retirementFault.failPromotionSync = true;
      const successor = { ...CREDS, token: "after-proved-unlink" };
      try {
        const signOut = await store.signOutIfAccount({
          accountId: CREDS.user.id,
          expectedToken: CREDS.token,
          cancellation: null,
          signal: null,
          onRemoved: () => undefined,
          onDiscarded: () => undefined,
        });
        expect(signOut.kind).toBe("deleted");
        expect(signOut).not.toHaveProperty("accountRetirement");
        expect(retirementFault.journalRenames).toBe(2);
        expect(await store.read()).toBeNull();
        const restarted = makeStore();
        await expect(restarted.readAccountRetirements(500)).rejects.toThrow(
          "directory sync failed",
        );
        expect((await restarted.signIn(successor, false, null)).outcome).toBe(
          "applied",
        );
        const observed = await restarted.observe(CREDS.token);
        expect(observed).toMatchObject({
          kind: "present",
          file: successor,
          retirementReadDeferred: true,
        });
        expect(observed.retirementHistory).toBeUndefined();
      } finally {
        retirementFault.failPromotionSync = false;
      }
      const firstReader = makeStore();
      const history = await firstReader.readAccountRetirements(500);
      expect(history.receipts).toEqual([
        expect.objectContaining({
          accountHash: credentialAccountHash(CREDS.user.id),
        }),
      ]);
      expect(await store.readAccountRetirements(500)).toEqual(history);
      expect(
        (await firstReader.observe(CREDS.token)).retirementHistory,
      ).toEqual(history);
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

  it("preserves the UUID from the local result across released rotation", async () => {
    const store = makeStore();
    await seedSignedIn(store);
    const removed = await store.signOutIfAccount({
      accountId: CREDS.user.id,
      expectedToken: CREDS.token,
      cancellation: null,
      signal: null,
      onRemoved: () => undefined,
      onDiscarded: () => undefined,
    });
    if (removed.kind !== "deleted") throw new Error("Sign-out did not commit");
    await releasedWrite({ ...CREDS, token: "released-sign-in" }, true);
    await releasedWrite({ ...CREDS, token: "released-rotate" }, false);
    const observer = makeStore();
    const history = await observer.readAccountRetirements(500);
    expect(removed.accountRetirement).toBeDefined();
    expect(history.receipts).toEqual([removed.accountRetirement]);
  });
});
