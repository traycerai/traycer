import {
  awaitCredentialReserve,
  awaitCredentialsLockRelease,
  gateCredentialsReserveFill,
  retirementFault,
} from "./credentials-retirement-fs.fixture";
import {
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  deleteCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import { withCredentialsLock } from "../credentials-lock";
import { isCredentialsReserveComplete } from "../credentials-reserve";
import { credentialsRetirementsPath } from "../credentials-retirements";
import {
  credentialAccountHash,
  readSidecar,
  writeSidecarState,
} from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
  isWindows,
  PRODUCTION_LOCK_WAIT_MS,
  PRODUCTION_RETIREMENT_READ_WAIT_MS,
} from "./credentials-mutation-fixture";

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn } = fixture;

  function makeStore() {
    return fixture.makeStore(
      async () => ({ kind: "network-error" }),
      PRODUCTION_LOCK_WAIT_MS,
      15,
    );
  }

  // Released stores recover the pending core delete before writing a successor
  // and write only the four core fields. Rotation alone keeps the settled epoch.
  async function releasedWrite(
    next: StoredCredentials,
    replace: boolean,
  ): Promise<void> {
    expect(await tryReleasedWrite(next, replace, PRODUCTION_LOCK_WAIT_MS)).toBe(
      true,
    );
  }

  async function tryReleasedWrite(
    next: StoredCredentials,
    replace: boolean,
    waitMs: number,
  ): Promise<boolean> {
    const result = await withCredentialsLock(
      {
        lockPath: fixture.lockPath,
        reason: "released writer",
        waitMs,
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
    return result.acquired;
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
      await awaitCredentialReserve(fixture, () => seedSignedIn(store));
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
          prepareFailed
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
        await expect(
          store.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
        ).rejects.toThrow("unresolved");
        expect(await store.read()).toEqual(CREDS);
      }
      const successor = { ...CREDS, token: "released-successor" };
      // A failed prepare must stay unproved even when the released replacement
      // advances the core past the intended sign-out epoch.
      await releasedWrite(successor, phase !== "prepare-rotation");
      if (phase === "prepare-replacement") await releasedWrite(successor, true);
      const restarted = makeStore();
      expect(
        await restarted.readAccountRetirements(
          PRODUCTION_RETIREMENT_READ_WAIT_MS,
        ),
      ).toEqual({
        receipts: completed
          ? [
              expect.objectContaining({
                accountHash: credentialAccountHash(CREDS.user.id),
              }),
            ]
          : [],
      });
      expect((await restarted.read())?.token).toBe(successor.token);
      expect(
        readdirSync(fixture.workDir).some((name) =>
          name.includes(".retirement-"),
        ),
      ).toBe(false);
    },
  );

  it("waits for a gated reserve fill before a released unlink-boundary writer", async () => {
    const store = makeStore();
    await awaitCredentialReserve(fixture, () => seedSignedIn(store));
    rmSync(`${fixture.credentialsPath}.reserve.0`, { force: true });
    const gate = gateCredentialsReserveFill(fixture.credentialsPath);
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.metaPath = fixture.metaPath;
    retirementFault.journalPath = credentialsRetirementsPath(
      fixture.credentialsPath,
    );
    retirementFault.phase = "unlink";
    let lockReleased: Promise<void> | undefined;
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe(
        "commit-failed",
      );
      retirementFault.phase = "";
      await gate.waitForEntry();
      expect(JSON.parse(readFileSync(fixture.lockPath, "utf8")).reason).toBe(
        "credentials-reserve",
      );

      expect(
        await tryReleasedWrite(
          { ...CREDS, token: "blocked-released-writer" },
          true,
          0,
        ),
      ).toBe(false);

      // Register the production reserve-lock release witness before releasing
      // the real filler held at its first reserve-piece sync.
      lockReleased = awaitCredentialsLockRelease(
        { lockPath: fixture.lockPath },
        async () => {},
      );
      gate.release();
      await lockReleased;
      expect(await isCredentialsReserveComplete(fixture.credentialsPath)).toBe(
        true,
      );
      await releasedWrite(
        { ...CREDS, token: "recovered-released-writer" },
        true,
      );
    } finally {
      retirementFault.phase = "";
      if (gate.hasEntered() && lockReleased === undefined)
        lockReleased = awaitCredentialsLockRelease(
          { lockPath: fixture.lockPath },
          async () => {},
        );
      gate.release();
      gate.clear();
      if (lockReleased !== undefined) await lockReleased;
    }
  });

  it("sees a reserve completed after the last lock release", async () => {
    // Another process can finish the fill after the final lock release, with no lock taken.
    await awaitCredentialReserve(fixture, async () => {
      const released = await withCredentialsLock(
        {
          lockPath: fixture.lockPath,
          reason: "released writer",
          waitMs: PRODUCTION_LOCK_WAIT_MS,
          pollIntervalMs: 10,
          signal: null,
        },
        async () => {},
      );
      expect(released.acquired).toBe(true);
      for (let index = 0; index < 16; index += 1) {
        writeFileSync(
          `${fixture.credentialsPath}.reserve.${index}`,
          Buffer.alloc(64 * 1024),
        );
      }
    });

    expect(await isCredentialsReserveComplete(fixture.credentialsPath)).toBe(
      true,
    );
    expect(existsSync(fixture.lockPath)).toBe(false);
  });

  it("sees a reserve completed by a fill whose lock release is refused", async () => {
    // A fill that cannot unlink its lock leaves the lock file behind but the reserve is whole.
    retirementFault.lockUnlinkRefusals = 3;
    try {
      makeStore();
      await awaitCredentialReserve(fixture, async () => {});

      expect(existsSync(fixture.lockPath)).toBe(true);
      expect(JSON.parse(readFileSync(fixture.lockPath, "utf8")).reason).toBe(
        "credentials-reserve",
      );
      expect(await isCredentialsReserveComplete(fixture.credentialsPath)).toBe(
        true,
      );
    } finally {
      retirementFault.lockUnlinkRefusals = 0;
      rmSync(fixture.lockPath, { force: true });
    }
  });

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
      retirementFault.phase = "after-unlink";
      try {
        expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
      } finally {
        retirementFault.phase = "";
      }
      const published = readFileSync(fixture.metaPath, "utf8");
      // A valid pending core and explicit absence are needed on this path.
      writeFileSync(fixture.credentialsPath, "{");
      await expect(
        store.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
      ).rejects.toThrow("unresolved");
      rmSync(fixture.credentialsPath);
      if (damage === "missing") rmSync(fixture.metaPath);
      else
        writeFileSync(fixture.metaPath, damage === "malformed" ? "{" : before);
      const restarted = makeStore();
      await expect(
        restarted.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
      ).rejects.toThrow("unresolved");
      writeFileSync(fixture.metaPath, published);
      expect(
        (
          await restarted.readAccountRetirements(
            PRODUCTION_RETIREMENT_READ_WAIT_MS,
          )
        ).receipts,
      ).toEqual([
        expect.objectContaining({
          accountHash: credentialAccountHash(CREDS.user.id),
        }),
      ]);
    },
  );

  it("keeps a rolled-back prepare unresolved after ordinary released sign-ins", async () => {
    const store = makeStore();
    await awaitCredentialReserve(fixture, () => seedSignedIn(store));
    const before = readFileSync(fixture.metaPath, "utf8");
    expect(JSON.parse(before)).toMatchObject({ epoch: 1, pending: null });
    const journalPath = credentialsRetirementsPath(fixture.credentialsPath);
    retirementFault.credentialsPath = fixture.credentialsPath;
    retirementFault.phase = "unlink";
    try {
      expect((await store.signOut(null, undefined)).outcome).toBe(
        "commit-failed",
      );
    } finally {
      retirementFault.phase = "";
    }
    expect(JSON.parse(readFileSync(fixture.metaPath, "utf8"))).toMatchObject({
      pending: { op: "signOut" },
    });
    const prepared = readFileSync(journalPath, "utf8");
    expect(JSON.parse(prepared)).toMatchObject({
      receipts: [],
      pending: { accountHash: credentialAccountHash(CREDS.user.id) },
    });
    expect(
      readdirSync(fixture.workDir).some((name) =>
        name.includes(".retirement-"),
      ),
    ).toBe(false);
    writeFileSync(fixture.metaPath, before);
    const restarted = makeStore();
    await expect(
      restarted.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
    ).rejects.toThrow("unresolved");
    await releasedWrite(CREDS, true);
    await releasedWrite(CREDS, true);
    expect(JSON.parse(readFileSync(fixture.metaPath, "utf8"))).toMatchObject({
      epoch: 3,
      pending: null,
    });
    expect(await restarted.read()).toEqual(CREDS);
    await expect(
      restarted.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
    ).rejects.toThrow("unresolved");
    expect(readFileSync(journalPath, "utf8")).toBe(prepared);
  });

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
        pending: null,
      });
      if (handoff === "after") await releasedWrite(released, false);
      expect(
        (await next.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS))
          .receipts,
      ).toEqual([
        expect.objectContaining({
          accountHash: credentialAccountHash(CREDS.user.id),
        }),
      ]);
      expect(await next.read()).toEqual(
        handoff === "before" ? successor : released,
      );
    },
  );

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
      await expect(
        store.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
      ).rejects.toThrow("unresolved");
    } finally {
      retirementFault.reportMalformedAfterUnlink = false;
    }
    expect(
      (
        await makeStore().readAccountRetirements(
          PRODUCTION_RETIREMENT_READ_WAIT_MS,
        )
      ).receipts,
    ).toHaveLength(1);
  });

  it.skipIf(isWindows)(
    "publishes one receipt after a later holder proves the unlink and syncs the journal",
    async () => {
      // A complete reserve takes no credential lock on subsequent store writes.
      const store = makeStore();
      await awaitCredentialReserve(fixture, () => seedSignedIn(store));
      retirementFault.metaPath = fixture.metaPath;
      retirementFault.journalPath = credentialsRetirementsPath(
        fixture.credentialsPath,
      );
      const priorReceipts = Array.from({ length: 2 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        accountHash: credentialAccountHash(`prior-account-${index}`),
        epoch: index + 1,
      }));
      writeFileSync(
        retirementFault.journalPath,
        JSON.stringify({
          receipts: priorReceipts,
          pending: null,
        }),
        { mode: 0o600 },
      );
      const promoted = {
        receipts: [
          ...priorReceipts,
          expect.objectContaining({
            accountHash: credentialAccountHash(CREDS.user.id),
          }),
        ],
      };
      retirementFault.journalRenames = 0;
      retirementFault.failPromotionSync = true;
      const successor = { ...CREDS, token: "after-proved-unlink" };
      let firstPublished: unknown;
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
        // A directory sync failure stops promotion after its rename. Inspect
        // that single disk image before another holder can reconcile it.
        firstPublished = JSON.parse(
          readFileSync(retirementFault.journalPath, "utf8"),
        );
        expect(firstPublished).toEqual({ ...promoted, pending: null });
        expect(await store.read()).toBeNull();
        const restarted = makeStore();
        await expect(
          restarted.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
        ).rejects.toThrow("directory sync failed");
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
      const history = await firstReader.readAccountRetirements(
        PRODUCTION_RETIREMENT_READ_WAIT_MS,
      );
      expect(history).toEqual(promoted);
      expect(firstPublished).toEqual({ ...history, pending: null });
      expect(
        await store.readAccountRetirements(PRODUCTION_RETIREMENT_READ_WAIT_MS),
      ).toEqual(history);
      expect(
        (await firstReader.observe(CREDS.token)).retirementHistory,
      ).toEqual(history);
    },
  );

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
    const history = await observer.readAccountRetirements(
      PRODUCTION_RETIREMENT_READ_WAIT_MS,
    );
    expect(removed.accountRetirement).toBeDefined();
    expect(history.receipts).toEqual([removed.accountRetirement]);
  });
});
