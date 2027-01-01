import { describe, expect, it } from "vitest";
import type { LocalAttemptFacts } from "@traycer-clients/shared/platform/runner-host";
import { recordObservationFromLocalAttempt } from "@/lib/host/fleet-update/record-attempt-observation";

// `recordObservationFromLocalAttempt` turns Desktop's published durable-record
// FACTS into the projector's record-derived arm. See the
// module's own doc: FACTS ONLY — nothing here may invent `execution`,
// `trigger`, busy counts, or an error, since those are things only a RUNNING
// host can report. `liveness` and its stamp are the one pair a reader on this
// machine CAN establish (D13), and they are FORWARDED from the publisher's own
// probe, never derived here from a phase. `toEqual` (exact shape), never
// `toMatchObject`, for every non-null case below — a subset match would not
// notice a future edit that started fabricating one of those fields, nor one
// that re-stamped `livenessObservedAtMs` with this reader's clock and made the
// projector's proof deadline unenforceable.

function facts(overrides: Partial<LocalAttemptFacts>): LocalAttemptFacts {
  return {
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.1.0",
    phase: "preparing",
    continuation: null,
    updatedAt: "2026-08-27T00:00:00.000Z",
    error: null,
    // Desktop's probed liveness (D13). `unknown` is the base fixture because
    // these cases are about the RECORD's facts; a case about liveness overrides
    // it explicitly.
    liveness: "unknown",
    livenessObservedAtMs: null,
    ...overrides,
  };
}

const HOST_ID = "host-1";
const OBSERVED_AT_MS = 1_000_000;

describe("recordObservationFromLocalAttempt", () => {
  it("null facts -> null", () => {
    expect(
      recordObservationFromLocalAttempt({
        hostId: HOST_ID,
        localAttempt: null,
        observedAtMs: OBSERVED_AT_MS,
      }),
    ).toBeNull();
  });

  it("an unrecognised phase string -> null (refusing beats guessing a newer vocabulary)", () => {
    // Widen only the closed phase union to simulate a newer wire value with one
    // assertion between comparable shapes.
    const futureFacts: Omit<LocalAttemptFacts, "phase"> & {
      readonly phase: string;
    } = {
      ...facts({}),
      phase: "some-future-phase-this-build-does-not-know",
    };
    expect(
      recordObservationFromLocalAttempt({
        hostId: HOST_ID,
        localAttempt: futureFacts as LocalAttemptFacts,
        observedAtMs: OBSERVED_AT_MS,
      }),
    ).toBeNull();
  });

  it.each(["complete", "superseded"] as const)(
    "a terminal phase with nothing to act on (%s) -> null",
    (phase) => {
      expect(
        recordObservationFromLocalAttempt({
          hostId: HOST_ID,
          localAttempt: facts({ phase }),
          observedAtMs: OBSERVED_AT_MS,
        }),
      ).toBeNull();
    },
  );

  // Keep the failed phase when the host is unreachable. After a packaged macOS
  // bootout the record may be the only evidence of failure.
  //
  // It is carried as FACTS here; the projector renders it as `kind: "unknown"`
  // with `lastKnownKind: "failed"`, so no surface can present it as current.
  it("a FAILED phase carries the facts — the host-down window is when it matters most", () => {
    expect(
      recordObservationFromLocalAttempt({
        hostId: HOST_ID,
        localAttempt: facts({ phase: "failed", attemptId: "attempt-failed" }),
        observedAtMs: OBSERVED_AT_MS,
      }),
    ).toEqual({
      hostId: HOST_ID,
      source: "durable-record",
      observedAtMs: OBSERVED_AT_MS,
      attemptId: "attempt-failed",
      targetVersion: "2.1.0",
      phase: "failed",
      errorMessage: null,
      errorCode: null,
      liveness: "unknown",
      livenessObservedAtMs: null,
      updatedAt: "2026-08-27T00:00:00.000Z",
      generation: 1,
      sequence: 1,
    });
  });

  // A post-swap failure can leave the host down. Preserve the recorded error
  // message because it may be the only surviving cause.
  it("a FAILED record's error.message becomes the observation's errorMessage", () => {
    const result = recordObservationFromLocalAttempt({
      hostId: HOST_ID,
      localAttempt: facts({
        phase: "failed",
        attemptId: "attempt-failed-2",
        error: {
          code: "service-start-failed",
          message: "the service did not start",
          phase: "restarting",
        },
      }),
      observedAtMs: OBSERVED_AT_MS,
    });
    expect(result?.errorMessage).toBe("the service did not start");
    expect(result?.errorCode).toBe("service-start-failed");
  });

  it("a non-failed record with error: null yields errorMessage: null", () => {
    const result = recordObservationFromLocalAttempt({
      hostId: HOST_ID,
      localAttempt: facts({ phase: "preparing", error: null }),
      observedAtMs: OBSERVED_AT_MS,
    });
    expect(result?.errorMessage).toBeNull();
  });

  // D13's stamp is the PUBLISHER's clock at its probe, and forwarding it
  // verbatim — `null` included — is what makes the projector's five-second
  // proof deadline enforceable. Re-stamping here with this reader's clock
  // would restart the proof's life on every read, which is the "cached
  // positive that never expires" defect the deadline exists for.
  it("forwards the publisher's liveness verdict and its stamp verbatim, never a re-stamp", () => {
    const probedAtMs = 1_774_000_000_000;
    expect(
      recordObservationFromLocalAttempt({
        hostId: HOST_ID,
        localAttempt: facts({
          phase: "restarting",
          liveness: "live",
          livenessObservedAtMs: probedAtMs,
          generation: 4,
          sequence: 9,
          updatedAt: "2026-08-27T00:00:05.000Z",
        }),
        observedAtMs: OBSERVED_AT_MS,
      }),
    ).toEqual({
      hostId: HOST_ID,
      source: "durable-record",
      observedAtMs: OBSERVED_AT_MS,
      attemptId: "attempt-1",
      targetVersion: "2.1.0",
      phase: "restarting",
      errorMessage: null,
      errorCode: null,
      liveness: "live",
      // NOT `OBSERVED_AT_MS`: the two are deliberately different numbers here
      // so a re-stamp cannot pass by coincidence.
      livenessObservedAtMs: probedAtMs,
      updatedAt: "2026-08-27T00:00:05.000Z",
      generation: 4,
      sequence: 9,
    });
  });

  it.each([
    "downloading",
    "preparing",
    "applying",
    "waiting-for-work",
    "waiting-to-activate",
    "restarting",
    "verifying",
  ] as const)(
    "a NON-terminal phase (%s) carries the facts, exactly and only",
    (phase) => {
      const input = facts({
        phase,
        attemptId: "attempt-non-terminal",
        targetVersion: "3.0.0",
      });
      const result = recordObservationFromLocalAttempt({
        hostId: HOST_ID,
        localAttempt: input,
        observedAtMs: OBSERVED_AT_MS,
      });
      // Liveness comes from the probe, independent of the phase.
      expect(result).toEqual({
        hostId: HOST_ID,
        source: "durable-record",
        observedAtMs: OBSERVED_AT_MS,
        attemptId: "attempt-non-terminal",
        targetVersion: "3.0.0",
        phase,
        errorMessage: null,
        errorCode: null,
        liveness: "unknown",
        livenessObservedAtMs: null,
        updatedAt: "2026-08-27T00:00:00.000Z",
        generation: 1,
        sequence: 1,
      });
    },
  );
});
