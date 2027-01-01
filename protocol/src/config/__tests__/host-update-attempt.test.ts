import { describe, expect, it } from "vitest";
import type { DurableBytes } from "../host-update-attempt";
import {
  HOST_UPDATE_REFUSES_RPC_CODE,
  decodeHostUpdateAttempt,
} from "../host-update-attempt";

// Test the protocol decoder directly. Compatibility depends on the key.
// (a) Ignore unknown top-level keys, even alongside a valid claim.
// (b) Malformed claims, recovery data and verification reports corrupt the
// record. This includes a missing or non-string verification mode and an
// invalid version-only report.
// (c) Drop verification with an unknown string mode so older builds can
// read a newer writer’s record without a schema bump.

const bytes = (text: string): DurableBytes => ({ kind: "bytes", text });

// A minimally valid v2 record - `downloading` is active, so every claim/
// recovery test starts from a phase that is neither parked nor terminal.
const VALID_ACTIVE: Record<string, unknown> = {
  schemaVersion: 2,
  attemptId: "attempt-1",
  generation: 1,
  sequence: 1,
  trigger: "manual",
  targetVersion: "1.2.3",
  phase: "downloading",
  execution: "active",
  continuation: null,
  progress: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  completedAt: null,
  error: null,
};

const VALID_PARKED: Record<string, unknown> = {
  ...VALID_ACTIVE,
  phase: "waiting-for-work",
  execution: "parked",
  continuation: "resume-apply",
};

function json(overrides: Record<string, unknown>): string {
  return JSON.stringify({ ...VALID_ACTIVE, ...overrides });
}

const VALID_CLAIM = {
  installedVersion: "1.0.0",
  installGeneration: "gen-a",
  stageFingerprint: "fp-a",
  allowDowngrade: true,
  acceptStoreFormatLoss: false,
};

const VALID_COMPLETE_RECOVERY = {
  recoveredBy: "attempt-executor" as const,
  outcome: "complete" as const,
  evidence: {
    installed: { kind: "verified" as const, version: "1.2.3" },
    staged: { kind: "absent" as const, version: null },
    running: {
      kind: "verified" as const,
      version: "1.2.3",
      ownerBound: true,
    },
  },
};

function completeTerminalJson(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    ...VALID_ACTIVE,
    phase: "complete",
    execution: "terminal",
    completedAt: "2026-01-01T00:05:00.000Z",
    ...overrides,
  });
}

describe("decodeHostUpdateAttempt (protocol module, imported directly)", () => {
  // ---- claim: additive, optional, legal on ANY phase ----------------------

  describe("claim baseline", () => {
    it("decodes a claim baseline attached to an ACTIVE record", () => {
      const result = decodeHostUpdateAttempt(
        bytes(json({ claim: VALID_CLAIM })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid")
        expect(result.value.claim).toEqual(VALID_CLAIM);
    });

    it("decodes a claim baseline attached to a PARKED record", () => {
      const result = decodeHostUpdateAttempt(
        bytes(JSON.stringify({ ...VALID_PARKED, claim: VALID_CLAIM })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid")
        expect(result.value.claim).toEqual(VALID_CLAIM);
    });

    it("decodes a claim baseline attached to a TERMINAL record", () => {
      const result = decodeHostUpdateAttempt(
        bytes(completeTerminalJson({ claim: VALID_CLAIM })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid")
        expect(result.value.claim).toEqual(VALID_CLAIM);
    });

    it("decodes with no claim key at all when claim is omitted, never inventing a claim", () => {
      const result = decodeHostUpdateAttempt(bytes(json({})));
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") expect("claim" in result.value).toBe(false);
    });

    it("preserves allowDowngrade verbatim as the consent the claim was made under, rather than recomputing it from version order", () => {
      // installedVersion (9.9.9) is newer than targetVersion (1.0.0) - a
      // downgrade by version order - yet the claim on record says consent
      // was withheld. The decoder must carry that value through unchanged,
      // not infer consent from the version comparison.
      const claim = {
        ...VALID_CLAIM,
        installedVersion: "9.9.9",
        allowDowngrade: false,
      };
      const result = decodeHostUpdateAttempt(
        bytes(json({ claim, targetVersion: "1.0.0" })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.claim?.allowDowngrade).toBe(false);
      }
    });

    it("reports corrupt when claim is explicitly null rather than omitted", () => {
      expect(decodeHostUpdateAttempt(bytes(json({ claim: null })))).toEqual({
        kind: "corrupt",
      });
    });

    it("decodes a claim written before acceptStoreFormatLoss existed as consent NOT given, never as corrupt", () => {
      // Every claim on disk before the key existed looks like this. Reading
      // it as corrupt would refuse to resume a perfectly good park; reading
      // it as consent given would authorize a data loss nobody consented to.
      const { acceptStoreFormatLoss: _dropped, ...legacyClaim } = VALID_CLAIM;
      const result = decodeHostUpdateAttempt(
        bytes(json({ claim: legacyClaim })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.claim?.acceptStoreFormatLoss).toBe(false);
      }
    });

    it("preserves acceptStoreFormatLoss verbatim, beside allowDowngrade, as the consent the claim was made under", () => {
      const claim = { ...VALID_CLAIM, acceptStoreFormatLoss: true };
      const result = decodeHostUpdateAttempt(bytes(json({ claim })));
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") expect(result.value.claim).toEqual(claim);
    });

    it("reports corrupt when acceptStoreFormatLoss is present but not a boolean", () => {
      expect(
        decodeHostUpdateAttempt(
          bytes(json({ claim: { ...VALID_CLAIM, acceptStoreFormatLoss: 1 } })),
        ),
      ).toEqual({ kind: "corrupt" });
    });
  });

  // ---- recovery: additive, optional, but describes a TERMINAL conclusion --

  // Recovery outcomes match only their namesake terminal phases. The phase
  // check alone cannot catch mismatched outcomes. Keep it as a separate
  // guard if the outcome set grows.

  describe("recovery provenance", () => {
    it("decodes a recovery record attached to a matching TERMINAL phase", () => {
      const result = decodeHostUpdateAttempt(
        bytes(completeTerminalJson({ recovery: VALID_COMPLETE_RECOVERY })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.recovery).toEqual(VALID_COMPLETE_RECOVERY);
      }
    });

    it("reports corrupt when recovery is attached to an ACTIVE (non-terminal) phase", () => {
      const result = decodeHostUpdateAttempt(
        bytes(json({ recovery: VALID_COMPLETE_RECOVERY })),
      );
      expect(result).toEqual({ kind: "corrupt" });
    });

    it("reports corrupt when recovery is attached to a PARKED (non-terminal) phase", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          JSON.stringify({
            ...VALID_PARKED,
            recovery: VALID_COMPLETE_RECOVERY,
          }),
        ),
      );
      expect(result).toEqual({ kind: "corrupt" });
    });

    it("decodes with no recovery key at all when recovery is omitted", () => {
      const result = decodeHostUpdateAttempt(bytes(completeTerminalJson({})));
      expect(result.kind).toBe("valid");
      if (result.kind === "valid")
        expect("recovery" in result.value).toBe(false);
    });
  });

  // ---- the phase-legality asymmetry between claim and recovery is deliberate

  describe("claim vs. recovery: phase legality is asymmetric by design", () => {
    it("accepts claim but rejects recovery on the very same active record", () => {
      const withClaim = decodeHostUpdateAttempt(
        bytes(json({ claim: VALID_CLAIM })),
      );
      expect(withClaim.kind).toBe("valid");

      const withRecovery = decodeHostUpdateAttempt(
        bytes(json({ recovery: VALID_COMPLETE_RECOVERY })),
      );
      expect(withRecovery).toEqual({ kind: "corrupt" });
    });

    it("accepts both claim and recovery together once the phase is terminal, since only recovery was ever phase-restricted", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            claim: VALID_CLAIM,
            recovery: VALID_COMPLETE_RECOVERY,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.claim).toEqual(VALID_CLAIM);
        expect(result.value.recovery).toEqual(VALID_COMPLETE_RECOVERY);
      }
    });
  });

  // ---- forward-compat: a field grown without a schema bump must decode ----

  describe("forward compatibility of fields added without a schema bump", () => {
    it("decodes a schemaVersion-2 record that predates both claim and recovery (neither key present) exactly as before", () => {
      const result = decodeHostUpdateAttempt(bytes(json({})));
      expect(result).toEqual({
        kind: "valid",
        version: 2,
        value: VALID_ACTIVE,
      });
    });
  });

  // ---- unknown-key tolerance ------------------------------------------------

  describe("unknown-key tolerance", () => {
    it("drops an unrecognized top-level key rather than carrying it into the decoded value", () => {
      const result = decodeHostUpdateAttempt(
        bytes(json({ someFutureFieldNoDecoderKnowsAboutYet: "x" })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect("someFutureFieldNoDecoderKnowsAboutYet" in result.value).toBe(
          false,
        );
      }
    });

    it("tolerates an unrecognized key alongside a legal claim and recovery pair on the same record", () => {
      // The realistic forward-compat shape: a future writer adds a field
      // this build has never heard of, on a record that is otherwise
      // entirely legal by today's rules.
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            claim: VALID_CLAIM,
            recovery: VALID_COMPLETE_RECOVERY,
            aFieldFromTheFuture: { anything: "goes" },
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect("aFieldFromTheFuture" in result.value).toBe(false);
        expect(result.value.claim).toEqual(VALID_CLAIM);
        expect(result.value.recovery).toEqual(VALID_COMPLETE_RECOVERY);
      }
    });
  });

  // ---- the corrupt verdict for `recovery` and `claim`: exact, not lenient --

  describe("the corrupt verdict for recovery and claim specifically", () => {
    it("reports corrupt for unparseable JSON, the one input with no shape to inspect at all", () => {
      expect(decodeHostUpdateAttempt(bytes("{not json"))).toEqual({
        kind: "corrupt",
      });
    });

    it("reports corrupt when claim is present but violates its own shape, distinct from a bad recovery", () => {
      const claim = { ...VALID_CLAIM, allowDowngrade: "yes" };
      expect(decodeHostUpdateAttempt(bytes(json({ claim })))).toEqual({
        kind: "corrupt",
      });
    });

    it("reports corrupt when recovery is present but its outcome disagrees with the record's own terminal phase", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            recovery: { ...VALID_COMPLETE_RECOVERY, outcome: "failed" },
          }),
        ),
      );
      expect(result).toEqual({ kind: "corrupt" });
    });

    it("does NOT report corrupt for the realistic forward-compat record: known-good base fields, an unknown extra key, and a legal claim - the case the header comment exists to keep decodable", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          json({
            claim: VALID_CLAIM,
            aHypotheticalFutureDiagnosticField: 42,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
    });
  });

  // ---- verification (Q1): the first key that answers (c), not (b) ---------

  describe("verification: recorded positively, and forward-compatible by DROPPING rather than corrupting", () => {
    const IDENTITY = { mode: "identity" };
    const VERSION_ONLY = {
      mode: "version-only",
      reason: "pid-start-stamp-missing",
      floor: "1.1.11",
    };

    it("decodes the identity mode on a complete record", () => {
      const result = decodeHostUpdateAttempt(
        bytes(completeTerminalJson({ verification: IDENTITY })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.verification).toEqual(IDENTITY);
      }
    });

    it("decodes the version-only mode, carrying the floor it was compared against verbatim", () => {
      // The floor is recorded rather than re-derived, because the value that
      // mattered is the one this run actually compared against - and that
      // constant has moved twice already.
      const result = decodeHostUpdateAttempt(
        bytes(completeTerminalJson({ verification: VERSION_ONLY })),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.verification).toEqual(VERSION_ONLY);
      }
    });

    it("decodes on a FAILED record, not only a complete one - a failed below-floor install is exactly where someone looks", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            phase: "failed",
            verification: VERSION_ONLY,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.verification).toEqual(VERSION_ONLY);
      }
    });

    it("decodes on a SUPERSEDED record - terminal is all three phases, not just complete", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            phase: "superseded",
            verification: IDENTITY,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.verification).toEqual(IDENTITY);
      }
    });

    it("decodes with no verification key at all when it is omitted, never inventing one", () => {
      // Absence is load-bearing in the OTHER direction for this key: a writer
      // that predates it records nothing, and readers must not read that as
      // "verified fully". The decoder's job is only to not fabricate a value.
      const result = decodeHostUpdateAttempt(bytes(completeTerminalJson({})));
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect("verification" in result.value).toBe(false);
      }
    });

    // ---- case (b): malformed corrupts, one row per way to be malformed ----

    it("reports corrupt when verification is not an object at all", () => {
      expect(
        decodeHostUpdateAttempt(
          bytes(completeTerminalJson({ verification: "version-only" })),
        ),
      ).toEqual({ kind: "corrupt" });
    });

    it("reports corrupt when mode is present but is not a string", () => {
      // The check the asymmetry costs: without validating `mode`'s TYPE, a
      // damaged value would fall through to the unknown-mode arm and be
      // silently dropped as a future vocabulary.
      expect(
        decodeHostUpdateAttempt(
          bytes(completeTerminalJson({ verification: { mode: 7 } })),
        ),
      ).toEqual({ kind: "corrupt" });
    });

    it("reports corrupt when version-only carries a reason it could not have been written with", () => {
      expect(
        decodeHostUpdateAttempt(
          bytes(
            completeTerminalJson({
              verification: { ...VERSION_ONLY, reason: "something-else" },
            }),
          ),
        ),
      ).toEqual({ kind: "corrupt" });
    });

    it("reports corrupt when version-only carries an empty floor, the value it exists to report", () => {
      expect(
        decodeHostUpdateAttempt(
          bytes(
            completeTerminalJson({
              verification: { ...VERSION_ONLY, floor: "" },
            }),
          ),
        ),
      ).toEqual({ kind: "corrupt" });
    });

    // ---- case (c): the arm no other key here takes -------------------------

    it("DROPS a well-formed verification naming a mode this build has never heard of, and keeps the record valid", () => {
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            verification: { mode: "some-future-mode", whatever: true },
            claim: VALID_CLAIM,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        // Dropped, not carried through as an unrecognized shape...
        expect("verification" in result.value).toBe(false);
        // ...and the REST of the record survives intact, which is the half
        // that makes this tolerance worth anything: an older build reading a
        // newer build's record still gets every field it does understand.
        expect(result.value.claim).toEqual(VALID_CLAIM);
        expect(result.value.phase).toBe("complete");
      }
    });

    // ---- terminal-only, on recovery's reasoning rather than by analogy ----

    it("reports corrupt when verification is attached to an ACTIVE record", () => {
      // It reports how the verify leg CONCLUDED, so a partial or crashed
      // writer must not be able to leave it on a live segment and make a
      // running attempt look already verified - or, worse, verified weakly.
      expect(
        decodeHostUpdateAttempt(bytes(json({ verification: IDENTITY }))),
      ).toEqual({ kind: "corrupt" });
    });

    it("reports corrupt when verification is attached to a PARKED record", () => {
      expect(
        decodeHostUpdateAttempt(
          bytes(JSON.stringify({ ...VALID_PARKED, verification: IDENTITY })),
        ),
      ).toEqual({ kind: "corrupt" });
    });

    it("accepts claim and verification together on a terminal record, since only the phase gate is shared", () => {
      // The pairing row, mirroring the claim/recovery one above: two additive
      // keys with different phase rules must not interfere on a record where
      // both are legal.
      const result = decodeHostUpdateAttempt(
        bytes(
          completeTerminalJson({
            claim: VALID_CLAIM,
            recovery: VALID_COMPLETE_RECOVERY,
            verification: VERSION_ONLY,
          }),
        ),
      );
      expect(result.kind).toBe("valid");
      if (result.kind === "valid") {
        expect(result.value.claim).toEqual(VALID_CLAIM);
        expect(result.value.recovery).toEqual(VALID_COMPLETE_RECOVERY);
        expect(result.value.verification).toEqual(VERSION_ONLY);
      }
    });
  });
});

// A wire-value pin, not a tautology. `HOST_UPDATE_REFUSES_RPC_CODE` exists so
// the CLI that STAMPS the code and the GUI that COMPARES it stop carrying two
// literals, and the value is the one already written into durable records by
// shipped CLIs. Rename the constant freely; change the string and every
// existing `failed` record stops being recognised as a refusal, which is a
// silent, one-way regression that no type can catch. The row is what makes
// that edit loud.
describe("HOST_UPDATE_REFUSES_RPC_CODE", () => {
  it("is the exact wire string a stamped refusal carries", () => {
    expect(HOST_UPDATE_REFUSES_RPC_CODE).toBe("host-refuses-rpc");
  });

  it("is the code a decoded terminal record reports, end to end", () => {
    const result = decodeHostUpdateAttempt(
      bytes(
        JSON.stringify({
          ...VALID_ACTIVE,
          phase: "failed",
          execution: "terminal",
          completedAt: "2026-01-01T00:05:00.000Z",
          error: {
            code: HOST_UPDATE_REFUSES_RPC_CODE,
            message: "the host refused the authenticated check",
            phase: "verifying",
          },
        }),
      ),
    );
    expect(result.kind).toBe("valid");
    if (result.kind !== "valid") return;
    expect(result.value.error?.code).toBe("host-refuses-rpc");
  });
});

// Additive and never a reason to refuse: without it the record's age decides.
describe("the boot a record was written in", () => {
  it("is read where the record names it", () => {
    const result = decodeHostUpdateAttempt(bytes(json({ bootId: "boot-a" })));

    expect(result.kind).toBe("valid");
    if (result.kind === "valid") expect(result.value.bootId).toBe("boot-a");
  });

  it.each([
    ["no bootId", undefined],
    ["an empty bootId", ""],
    ["a numeric bootId", 7],
    ["a null bootId", null],
  ])("leaves a record with %s readable and without one", (_label, bootId) => {
    const result = decodeHostUpdateAttempt(bytes(json({ bootId })));

    expect(result.kind).toBe("valid");
    if (result.kind === "valid") expect("bootId" in result.value).toBe(false);
  });
});
