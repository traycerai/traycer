import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  credentialsSignOutGenerationPath,
  recordCredentialsSignOut,
} from "../credentials-sign-out";
import {
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import {
  commitMutation,
  credentialAccountHash,
  currentAccountRetirement,
  defaultSidecarState,
  digestCredentials,
  hasTombstone,
  readSidecar,
  recoverPending,
  retirementHistoryOf,
  runInitGate,
  writeSidecarState,
  type CommitOutcome,
  type CommitPaths,
  type PendingRecord,
  type SidecarState,
} from "../credentials-wal";

const renameFault = vi.hoisted(() => {
  // The shared worker may already have loaded credentials-fs with a different rename.
  vi.resetModules();
  return { path: "", failuresRemaining: 0, code: "EIO" };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (
        String(args[1]) === renameFault.path &&
        renameFault.failuresRemaining > 0
      ) {
        renameFault.failuresRemaining -= 1;
        throw Object.assign(new Error("simulated credential rename failure"), {
          code: renameFault.code,
        });
      }
      await actual.rename(...args);
    },
  };
});

/** The epoch a current writer's first sign-out commits. */
const SIGN_OUT_RANGE = 2 ** 24;

const CREDS: StoredCredentials = {
  token: "access-token",
  refreshToken: "refresh-token",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "u1", email: "ada@traycer.ai", name: "Ada" },
};

function committed(out: CommitOutcome): {
  state: SidecarState;
  mtimeMs: number | null;
} {
  if (out.kind !== "committed") {
    throw new Error(`expected committed, got ${out.kind}`);
  }
  return { state: out.state, mtimeMs: out.mtimeMs };
}

describe("credentials WAL", () => {
  let workDir: string;
  let paths: CommitPaths;
  let lockPath: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "traycer-cred-wal-test-"));
    renameFault.path = "";
    renameFault.failuresRemaining = 0;
    renameFault.code = "EIO";
    paths = {
      credentialsPath: join(workDir, "credentials"),
      metaPath: join(workDir, "credentials.meta.json"),
    };
    lockPath = join(workDir, "credentials.lock");
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("keeps token-free receipt hashes across new writers and accepts older writer projections", async () => {
    const old = defaultSidecarState(0);
    const signedIn = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: old,
      }),
    ).state;
    const accountHash = credentialAccountHash(CREDS.user.id);
    const emailHash = credentialAccountHash(CREDS.user.email);
    const signedOut = committed(
      await commitMutation({
        paths,
        op: "signOut",
        target: {
          kind: "delete",
          retirementAccountHash: accountHash,
          retirementEmailHash: emailHash,
        },
        currentState: signedIn,
      }),
    ).state;
    expect(signedOut.accountRetirements).toEqual([
      {
        accountHash,
        emailHash,
        id: expect.stringMatching(/^[a-f0-9-]{36}$/),
        epoch: signedOut.epoch,
      },
    ]);
    const raw = readFileSync(paths.metaPath, "utf8");
    expect(raw).not.toContain(CREDS.user.id);
    expect(raw).not.toContain(CREDS.user.email);
    expect(raw).not.toContain(CREDS.token);
    expect(raw).not.toContain(CREDS.refreshToken);

    // The old reader validates the core fields and projects only those fields.
    const legacyRead: unknown = JSON.parse(raw);
    if (
      legacyRead === null ||
      typeof legacyRead !== "object" ||
      !("epoch" in legacyRead) ||
      typeof legacyRead.epoch !== "number" ||
      !("lastMutation" in legacyRead) ||
      legacyRead.lastMutation !== "signOut" ||
      !("mtimeFloorMs" in legacyRead) ||
      typeof legacyRead.mtimeFloorMs !== "number" ||
      !("pending" in legacyRead) ||
      legacyRead.pending !== null
    )
      throw new Error("legacy reader rejected the receipt-bearing WAL");
    const legacyProjection: SidecarState = {
      epoch: legacyRead.epoch,
      lastMutation: legacyRead.lastMutation,
      mtimeFloorMs: legacyRead.mtimeFloorMs,
      pending: legacyRead.pending,
    };
    expect(hasTombstone(legacyProjection)).toBe(true);
    const newWrite = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: signedOut,
      }),
    ).state;
    expect(newWrite.accountRetirements).toEqual(signedOut.accountRetirements);
    expect(await readSidecar(paths.metaPath)).toEqual({
      kind: "present",
      state: newWrite,
    });

    // A receipt-aware older reader projects only the three original fields
    // before the next mutation. The newer reader still sees its account cutoff.
    const legacyPayload: unknown =
      "accountRetirements" in legacyRead &&
      Array.isArray(legacyRead.accountRetirements)
        ? legacyRead.accountRetirements[0]
        : undefined;
    if (
      legacyPayload === null ||
      typeof legacyPayload !== "object" ||
      !("accountHash" in legacyPayload) ||
      legacyPayload.accountHash !== accountHash ||
      !("id" in legacyPayload) ||
      typeof legacyPayload.id !== "string" ||
      !("epoch" in legacyPayload) ||
      legacyPayload.epoch !== legacyProjection.epoch
    )
      throw new Error("the old receipt fields did not parse");
    const olderReceipt = {
      accountHash,
      id: legacyPayload.id,
      epoch: legacyPayload.epoch,
    };
    const receiptAwareWrite = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: {
          ...legacyProjection,
          accountRetirements: [olderReceipt],
        },
      }),
    ).state;
    expect(receiptAwareWrite.accountRetirements).toEqual([olderReceipt]);
    expect(await readSidecar(paths.metaPath)).toEqual({
      kind: "present",
      state: receiptAwareWrite,
    });

    const legacyWrite = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: legacyProjection,
      }),
    ).state;
    expect(legacyWrite.accountRetirements).toBeUndefined();
    expect(await readSidecar(paths.metaPath)).toEqual({
      kind: "present",
      state: legacyWrite,
    });
    expect((await readCredentialsFile(paths.credentialsPath))?.user).toEqual(
      CREDS.user,
    );
  });

  it("recovers a prepared sign-out and keeps only the newest bounded account receipts", async () => {
    const oldReceipts = Array.from({ length: 64 }, (_, index) => ({
      accountHash: index.toString(16).padStart(16, "0"),
      id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
      epoch: index + 1,
    }));
    const receipt = {
      accountHash: credentialAccountHash(CREDS.user.id),
      emailHash: credentialAccountHash(CREDS.user.email),
      id: "00000000-0000-4000-8000-000000000080",
      epoch: 65,
    };
    await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
    await writeSidecarState(paths.metaPath, {
      epoch: 64,
      lastMutation: "signIn",
      mtimeFloorMs: 0,
      accountRetirements: oldReceipts,
      pending: {
        op: "signOut",
        nextEpoch: receipt.epoch,
        targetDigest: null,
        floorCandidate: 0,
        accountRetirement: receipt,
      },
    });
    expect(
      await runInitGate({ paths, lockPath, waitMs: 1_000, pollIntervalMs: 10 }),
    ).toBe("ready");
    expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
    const read = await readSidecar(paths.metaPath);
    expect(read).toMatchObject({
      kind: "present",
      state: {
        pending: null,
        accountRetirements: [
          ...oldReceipts.slice(1),
          { ...receipt, epoch: SIGN_OUT_RANGE },
        ],
      },
    });
  });

  it("records the newest receipt epoch its cap drops, and nothing for a superseded one", async () => {
    let state = defaultSidecarState(0);
    const signOut = async (accountId: string): Promise<SidecarState> => {
      state = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: {
            kind: "write",
            credentials: { ...CREDS, user: { ...CREDS.user, id: accountId } },
          },
          currentState: state,
        }),
      ).state;
      state = committed(
        await commitMutation({
          paths,
          op: "signOut",
          target: {
            kind: "delete",
            retirementAccountHash: credentialAccountHash(accountId),
          },
          currentState: state,
        }),
      ).state;
      return state;
    };
    for (let index = 0; index < 64; index += 1) await signOut(`user-${index}`);
    const first = state.accountRetirements?.[0];
    // A second sign-out of a retained account replaces its receipt: no
    // sign-out is lost, so nothing is recorded as dropped.
    await signOut("user-1");
    expect(state.accountRetirements).toHaveLength(64);
    // A full list says it has dropped nothing.
    expect(state.retirementsEvictedThrough).toBe(0);

    await signOut("user-64");
    expect(state.accountRetirements).toHaveLength(64);
    expect(state.accountRetirements?.[0]?.accountHash).not.toBe(
      first?.accountHash,
    );
    const read = await readSidecar(paths.metaPath);
    expect(read).toMatchObject({
      kind: "present",
      state: { retirementsEvictedThrough: first?.epoch },
    });

    // Carried by every later write, the one that is no sign-out included.
    const signedIn = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: state,
      }),
    ).state;
    expect(signedIn.retirementsEvictedThrough).toBe(first?.epoch);
  });

  it("bounds what an older writer may have dropped from its full receipt list", async () => {
    const receipts = Array.from({ length: 64 }, (_, index) => ({
      accountHash: index.toString(16).padStart(16, "0"),
      id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
      epoch: 2 * index + 10,
    }));
    // What a writer that predates the watermark leaves: the list, capped.
    writeFileSync(
      paths.metaPath,
      JSON.stringify({
        epoch: 200,
        lastMutation: "signIn",
        mtimeFloorMs: 0,
        pending: null,
        accountRetirements: receipts,
      }),
    );
    const read = await readSidecar(paths.metaPath);
    expect(read).toMatchObject({
      kind: "present",
      state: { retirementsEvictedThrough: 9 },
    });
    if (read.kind !== "present") throw new Error("sidecar did not read");

    // The next writer keeps that bound.
    const signedIn = committed(
      await commitMutation({
        paths,
        op: "signIn",
        target: { kind: "write", credentials: CREDS },
        currentState: read.state,
      }),
    ).state;
    expect(signedIn.retirementsEvictedThrough).toBe(9);

    // A list that is not full has dropped nothing.
    writeFileSync(
      paths.metaPath,
      JSON.stringify({
        epoch: 200,
        lastMutation: "signIn",
        mtimeFloorMs: 0,
        pending: null,
        accountRetirements: receipts.slice(1),
      }),
    );
    const partial = await readSidecar(paths.metaPath);
    if (partial.kind !== "present") throw new Error("sidecar did not read");
    expect(partial.state.retirementsEvictedThrough).toBeUndefined();
  });

  describe("digestCredentials", () => {
    it("matches the exact bytes the write primitive lands", async () => {
      await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
      const onDisk = readFileSync(paths.credentialsPath, "utf8");
      const { createHash } = await import("node:crypto");
      expect(digestCredentials(CREDS)).toBe(
        createHash("sha256").update(onDisk).digest("hex"),
      );
    });
  });

  describe("readSidecar", () => {
    it("reports missing when absent", async () => {
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "missing" });
    });

    it("reports malformed on unparseable content", async () => {
      writeFileSync(paths.metaPath, "not json");
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("reports malformed for valid JSON with an out-of-range mtime floor", async () => {
      // Correct field types, but a floor no Date can represent: it must fail
      // closed here, not parse `present` and later break at utimes post-spend.
      writeFileSync(
        paths.metaPath,
        JSON.stringify({
          epoch: 0,
          lastMutation: null,
          mtimeFloorMs: 1e300,
          pending: null,
        }),
      );
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("reports malformed for an mtime floor inside the max-Date bump headroom", async () => {
      // The top 16s below max-Date must be rejected: a validated floor plus the
      // largest post-parse bump (bumpMtimeAbove escalates up to 16s) would
      // otherwise overflow Date and fault at utimes AFTER a spend.
      writeFileSync(
        paths.metaPath,
        JSON.stringify({
          epoch: 0,
          lastMutation: null,
          mtimeFloorMs: 8_640_000_000_000_000,
          pending: null,
        }),
      );
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("reports malformed for a non-integer epoch", async () => {
      writeFileSync(
        paths.metaPath,
        JSON.stringify({
          epoch: 1.5,
          lastMutation: null,
          mtimeFloorMs: 0,
          pending: null,
        }),
      );
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("reports malformed for a write pending missing its target digest", async () => {
      writeFileSync(
        paths.metaPath,
        JSON.stringify({
          epoch: 0,
          lastMutation: null,
          mtimeFloorMs: 0,
          pending: {
            op: "signIn",
            nextEpoch: 1,
            targetDigest: null,
            floorCandidate: 0,
          },
        }),
      );
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("reports malformed for a sign-out pending carrying a spurious digest", async () => {
      writeFileSync(
        paths.metaPath,
        JSON.stringify({
          epoch: 0,
          lastMutation: null,
          mtimeFloorMs: 0,
          pending: {
            op: "signOut",
            nextEpoch: 1,
            targetDigest: "deadbeef",
            floorCandidate: 0,
          },
        }),
      );
      expect(await readSidecar(paths.metaPath)).toEqual({ kind: "malformed" });
    });

    it("round-trips a written state", async () => {
      const state = defaultSidecarState(0);
      await writeSidecarState(paths.metaPath, state);
      expect(await readSidecar(paths.metaPath)).toEqual({
        kind: "present",
        state,
      });
    });
  });

  describe("hasTombstone", () => {
    it("is true for a committed sign-out and a pending sign-out", () => {
      expect(
        hasTombstone({
          epoch: 1,
          lastMutation: "signOut",
          mtimeFloorMs: 0,
          pending: null,
        }),
      ).toBe(true);
      expect(
        hasTombstone({
          epoch: 0,
          lastMutation: "signIn",
          mtimeFloorMs: 0,
          pending: {
            op: "signOut",
            nextEpoch: 1,
            targetDigest: null,
            floorCandidate: 0,
          },
        }),
      ).toBe(true);
    });

    it("is false for a live session and a fresh sidecar", () => {
      expect(
        hasTombstone({
          epoch: 1,
          lastMutation: "signIn",
          mtimeFloorMs: 0,
          pending: null,
        }),
      ).toBe(false);
      expect(hasTombstone(defaultSidecarState(0))).toBe(false);
    });
  });

  describe("commitMutation", () => {
    it("signIn writes F and finalizes with a fresh epoch", async () => {
      const out = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: defaultSidecarState(0),
        }),
      );
      expect(out.state).toMatchObject({
        epoch: 1,
        lastMutation: "signIn",
        pending: null,
      });
      expect(out.mtimeMs).not.toBeNull();
      expect(await readCredentialsFile(paths.credentialsPath)).toEqual(CREDS);
      expect(await readSidecar(paths.metaPath)).toEqual({
        kind: "present",
        state: out.state,
      });
    });

    it("rotate keeps the epoch and preserves the session", async () => {
      const signedIn = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: defaultSidecarState(0),
        }),
      );
      const rotated = committed(
        await commitMutation({
          paths,
          op: "rotate",
          target: { kind: "write", credentials: { ...CREDS, token: "rot" } },
          currentState: signedIn.state,
        }),
      );
      expect(rotated.state.epoch).toBe(signedIn.state.epoch);
      expect(rotated.state.lastMutation).toBe("rotate");
    });

    it("signOut deletes F and lands a tombstone at a fresh epoch", async () => {
      const signedIn = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: defaultSidecarState(0),
        }),
      );
      const out = committed(
        await commitMutation({
          paths,
          op: "signOut",
          target: { kind: "delete" },
          currentState: signedIn.state,
        }),
      );
      expect(out.state.epoch).toBeGreaterThan(signedIn.state.epoch);
      expect(out.state.lastMutation).toBe("signOut");
      expect(out.mtimeMs).toBeNull();
      expect(hasTombstone(out.state)).toBe(true);
      expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
    });

    it("keeps the mtime floor strictly increasing across signIn -> signOut -> signIn", async () => {
      const first = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: defaultSidecarState(0),
        }),
      );
      const out = committed(
        await commitMutation({
          paths,
          op: "signOut",
          target: { kind: "delete" },
          currentState: first.state,
        }),
      );
      const recreated = committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: out.state,
        }),
      );
      expect(first.mtimeMs).not.toBeNull();
      expect(recreated.mtimeMs).not.toBeNull();
      // The recreated file outranks the deleted one, so the host owner cache
      // cannot serve a stale owner after a sign-out/sign-in.
      expect(recreated.mtimeMs ?? 0).toBeGreaterThan(first.mtimeMs ?? 0);
    });
  });

  describe("recoverPending", () => {
    it("completes a pending sign-out with F present, carrying the floor", async () => {
      await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
      const state: SidecarState = {
        epoch: 3,
        lastMutation: "signIn",
        mtimeFloorMs: 100,
        pending: {
          op: "signOut",
          nextEpoch: 4,
          targetDigest: null,
          floorCandidate: 12345,
        },
      };
      const recovered = await recoverPending({ paths, state });
      expect(recovered.epoch).toBeGreaterThan(4);
      expect(recovered).toMatchObject({
        lastMutation: "signOut",
        mtimeFloorMs: 12345,
        pending: null,
      });
      expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
    });

    it("completes a pending sign-out with F already absent (no throw)", async () => {
      const state: SidecarState = {
        epoch: 3,
        lastMutation: null,
        mtimeFloorMs: 0,
        pending: {
          op: "signOut",
          nextEpoch: 4,
          targetDigest: null,
          floorCandidate: 999,
        },
      };
      const recovered = await recoverPending({ paths, state });
      expect(recovered.lastMutation).toBe("signOut");
      expect(recovered.epoch).toBeGreaterThan(4);
      expect(recovered.mtimeFloorMs).toBe(999);
      expect(recovered.pending).toBeNull();
    });

    it("finalizes a pending write whose apply landed (F matches the digest)", async () => {
      await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
      const state: SidecarState = {
        epoch: 0,
        lastMutation: null,
        mtimeFloorMs: 0,
        pending: {
          op: "signIn",
          nextEpoch: 1,
          targetDigest: digestCredentials(CREDS),
          floorCandidate: 0,
        },
      };
      const recovered = await recoverPending({ paths, state });
      expect(recovered.epoch).toBe(1);
      expect(recovered.lastMutation).toBe("signIn");
      expect(recovered.pending).toBeNull();
      expect(await readCredentialsFile(paths.credentialsPath)).toEqual(CREDS);
    });

    it("publishes the tombstone when rolling back an absent pending write", async () => {
      await recordCredentialsSignOut(paths.credentialsPath);
      const markerPath = credentialsSignOutGenerationPath(
        paths.credentialsPath,
      );
      const previousMarker = readFileSync(markerPath, "utf8");
      const state: SidecarState = {
        epoch: 2,
        lastMutation: "signOut",
        mtimeFloorMs: 0,
        pending: {
          op: "signIn",
          nextEpoch: 3,
          targetDigest: digestCredentials(CREDS),
          floorCandidate: 0,
        },
      };
      const recovered = await recoverPending({ paths, state });
      // A mismatching write under a committed tombstone commits a fresh
      // sign-out epoch, not the pending write's older nextEpoch.
      expect(recovered.epoch).toBeGreaterThan(3);
      expect(recovered.lastMutation).toBe("signOut");
      expect(recovered.pending).toBeNull();
      expect(readFileSync(markerPath, "utf8")).not.toBe(previousMarker);
    });

    // A current writer prepares its sign-out at the next range; a released
    // writer prepared it one epoch on, and recovery carries its receipt into
    // the range so the sign-out still names its account.
    it.each([
      ["a current writer's", SIGN_OUT_RANGE],
      ["a released writer's", 3],
    ])(
      "completes %s prepared sign-out with one marker advance and its receipt once, still the current one",
      async (_writer, preparedEpoch) => {
        await recordCredentialsSignOut(paths.credentialsPath);
        const markerPath = credentialsSignOutGenerationPath(
          paths.credentialsPath,
        );
        const previousMarker = readFileSync(markerPath, "utf8");
        const earlier = {
          accountHash: credentialAccountHash("u0"),
          id: "00000000-0000-4000-8000-000000000001",
          epoch: 1,
        };
        const receipt = {
          accountHash: credentialAccountHash(CREDS.user.id),
          id: "00000000-0000-4000-8000-000000000002",
          epoch: preparedEpoch,
        };
        await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
        const recovered = await recoverPending({
          paths,
          state: {
            epoch: 2,
            lastMutation: "signIn",
            mtimeFloorMs: 0,
            accountRetirements: [earlier],
            retirementsEvictedThrough: 0,
            pending: {
              op: "signOut",
              nextEpoch: preparedEpoch,
              targetDigest: null,
              floorCandidate: 0,
              accountRetirement: receipt,
            },
          },
        });

        const active = { ...receipt, epoch: SIGN_OUT_RANGE };
        expect(recovered).toEqual({
          epoch: SIGN_OUT_RANGE,
          lastMutation: "signOut",
          mtimeFloorMs: 0,
          pending: null,
          accountRetirements: [earlier, active],
        });
        expect(currentAccountRetirement(recovered)).toEqual(active);
        expect(readFileSync(markerPath, "utf8")).not.toBe(previousMarker);
        expect(await readSidecar(paths.metaPath)).toEqual({
          kind: "present",
          state: recovered,
        });
      },
    );

    // One sign-out is one receipt and one range advance: a current writer's
    // sign-out already began its range, and a released writer's did not.
    it.each([
      ["a current writer's", SIGN_OUT_RANGE, SIGN_OUT_RANGE],
      ["a released writer's", 5, SIGN_OUT_RANGE],
    ])(
      "keeps %s committed sign-out's receipts, watermark and undo digest, with one range advance, when it rolls back a write that never landed",
      async (_writer, signedOutEpoch, recoveredEpoch) => {
        const earlier = {
          accountHash: credentialAccountHash("u0"),
          id: "00000000-0000-4000-8000-000000000005",
          epoch: 2,
        };
        const signedOut = {
          accountHash: credentialAccountHash(CREDS.user.id),
          id: "00000000-0000-4000-8000-000000000003",
          epoch: signedOutEpoch,
        };
        await writeCredentialsFile(
          paths.credentialsPath,
          { ...CREDS, token: "stray" },
          0,
        );
        const recovered = await recoverPending({
          paths,
          state: {
            epoch: signedOutEpoch,
            lastMutation: "signOut",
            mtimeFloorMs: 0,
            undoTokenDigest: "a".repeat(64),
            accountRetirements: [earlier, signedOut],
            retirementsEvictedThrough: 1,
            pending: {
              op: "signIn",
              nextEpoch: signedOutEpoch + 1,
              targetDigest: digestCredentials(CREDS),
              floorCandidate: 0,
            },
          },
        });

        const active = { ...signedOut, epoch: recoveredEpoch };
        expect(recovered).toMatchObject({
          epoch: recoveredEpoch,
          lastMutation: "signOut",
          pending: null,
          undoTokenDigest: "a".repeat(64),
          accountRetirements: [earlier, active],
          retirementsEvictedThrough: 1,
        });
        expect(currentAccountRetirement(recovered)).toEqual(active);
        expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
      },
    );

    it.each(["a sign-out", "a prepared sign-out's recovery"] as const)(
      "commits its account's receipt in %s whose marker cannot be replaced",
      async (transition) => {
        const markerPath = credentialsSignOutGenerationPath(
          paths.credentialsPath,
        );
        await recordCredentialsSignOut(paths.credentialsPath);
        const previousMarker = readFileSync(markerPath, "utf8");
        renameFault.path = markerPath;
        renameFault.failuresRemaining = Number.POSITIVE_INFINITY;
        renameFault.code = "EACCES";
        await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
        const accountHash = credentialAccountHash(CREDS.user.id);
        const signedIn: SidecarState = {
          epoch: 1,
          lastMutation: "signIn",
          mtimeFloorMs: 0,
          pending: null,
        };

        const state =
          transition === "a sign-out"
            ? committed(
                await commitMutation({
                  paths,
                  op: "signOut",
                  target: {
                    kind: "delete",
                    retirementAccountHash: accountHash,
                  },
                  currentState: signedIn,
                }),
              ).state
            : await recoverPending({
                paths,
                state: {
                  ...signedIn,
                  pending: {
                    op: "signOut",
                    nextEpoch: SIGN_OUT_RANGE,
                    targetDigest: null,
                    floorCandidate: 0,
                    accountRetirement: {
                      accountHash,
                      id: "00000000-0000-4000-8000-000000000004",
                      epoch: SIGN_OUT_RANGE,
                    },
                  },
                },
              });

        expect(state).toMatchObject({
          epoch: SIGN_OUT_RANGE,
          lastMutation: "signOut",
          pending: null,
        });
        expect(retirementHistoryOf(state).receipts).toEqual([
          expect.objectContaining({ accountHash, epoch: SIGN_OUT_RANGE }),
        ]);
        expect(await readSidecar(paths.metaPath)).toEqual({
          kind: "present",
          state,
        });
        expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
        expect(readFileSync(markerPath, "utf8")).toBe(previousMarker);
      },
    );

    it("rolls back a pending write whose F holds different bytes (digest mismatch)", async () => {
      await writeCredentialsFile(
        paths.credentialsPath,
        { ...CREDS, token: "other" },
        0,
      );
      const state: SidecarState = {
        epoch: 2,
        lastMutation: null,
        mtimeFloorMs: 0,
        pending: {
          op: "signIn",
          nextEpoch: 3,
          targetDigest: digestCredentials(CREDS),
          floorCandidate: 0,
        },
      };
      const recovered = await recoverPending({ paths, state });
      expect(recovered.epoch).toBe(2);
      expect(recovered.pending).toBeNull();
    });

    it("restores absence on a digest mismatch under a committed sign-out (no resurrection)", async () => {
      // Committed base is a sign-out (F must be absent), but a stale/foreign
      // writer left a *different* valid file mid sign-in. Recovery must delete F
      // so the sidecar-blind host cannot adopt it and undo the logout.
      await writeCredentialsFile(
        paths.credentialsPath,
        { ...CREDS, token: "stray" },
        0,
      );
      const state: SidecarState = {
        epoch: 5,
        lastMutation: "signOut",
        mtimeFloorMs: 0,
        pending: {
          op: "signIn",
          nextEpoch: 6,
          targetDigest: digestCredentials(CREDS),
          floorCandidate: 0,
        },
      };
      const recovered = await recoverPending({ paths, state });
      expect(recovered.lastMutation).toBe("signOut");
      expect(recovered.epoch).toBeGreaterThan(6);
      expect(recovered.pending).toBeNull();
      expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
    });

    it("recovers when a rollback deletes future-dated credentials before a disk-full write", async () => {
      const committedFloor = Date.now() + 60_000;
      const state: SidecarState = {
        epoch: 5,
        lastMutation: "signOut",
        mtimeFloorMs: committedFloor,
        pending: {
          op: "signIn",
          nextEpoch: 6,
          targetDigest: digestCredentials(CREDS),
          floorCandidate: committedFloor,
        },
      };
      await writeSidecarState(paths.metaPath, state);
      await recordCredentialsSignOut(paths.credentialsPath);
      const markerPath = credentialsSignOutGenerationPath(
        paths.credentialsPath,
      );
      const previousMarker = readFileSync(markerPath, "utf8");
      const stray = await writeCredentialsFile(
        paths.credentialsPath,
        { ...CREDS, token: "stray" },
        committedFloor + 86_400_000,
      );
      renameFault.path = paths.metaPath;
      renameFault.failuresRemaining = 1;
      renameFault.code = "ENOSPC";

      await expect(recoverPending({ paths, state })).rejects.toMatchObject({
        code: "ENOSPC",
      });
      expect(await readCredentialsFile(paths.credentialsPath)).toBeNull();
      expect(readFileSync(markerPath, "utf8")).toBe(previousMarker);

      const pendingAfterFailure = await readSidecar(paths.metaPath);
      if (pendingAfterFailure.kind !== "present") {
        throw new Error("the committed sign-out tombstone did not survive");
      }
      expect(pendingAfterFailure.state).toEqual(state);
      const recovered = await recoverPending({
        paths,
        state: pendingAfterFailure.state,
      });
      expect(recovered.epoch).toBeGreaterThan(6);
      expect(await readSidecar(paths.metaPath)).toEqual({
        kind: "present",
        state: recovered,
      });
      expect(readFileSync(markerPath, "utf8")).not.toBe(previousMarker);

      committed(
        await commitMutation({
          paths,
          op: "signIn",
          target: { kind: "write", credentials: CREDS },
          currentState: recovered,
        }),
      );
      expect(await readCredentialsFile(paths.credentialsPath)).toEqual(CREDS);
      const signedInMtime = statSync(paths.credentialsPath).mtimeMs;
      expect(signedInMtime).toBeGreaterThan(committedFloor);
      expect(signedInMtime).toBeLessThan(stray.mtimeMs);
    });
  });

  describe("runInitGate", () => {
    const gate = (waitMs: number) =>
      runInitGate({ paths, lockPath, waitMs, pollIntervalMs: 25 });

    it("is ready and completes recovery when the lock is free", async () => {
      await writeCredentialsFile(paths.credentialsPath, CREDS, 0);
      const pending: PendingRecord = {
        op: "signIn",
        nextEpoch: 1,
        targetDigest: digestCredentials(CREDS),
        floorCandidate: 0,
      };
      await writeSidecarState(paths.metaPath, {
        epoch: 0,
        lastMutation: null,
        mtimeFloorMs: 0,
        pending,
      });
      expect(await gate(200)).toBe("ready");
      const read = await readSidecar(paths.metaPath);
      expect(read).toMatchObject({
        kind: "present",
        state: { pending: null, epoch: 1 },
      });
    });

    it("defers recovery when a live holder keeps the lock", async () => {
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, acquisitionNonce: "held" }),
      );
      expect(await gate(100)).toBe("recovery-deferred");
    });

    it("reports unavailable on an I/O failure under the lock", async () => {
      // A directory at the sidecar path makes readSidecar throw (EISDIR).
      mkdirSync(paths.metaPath, { recursive: true });
      expect(await gate(200)).toBe("unavailable");
    });
  });
});
