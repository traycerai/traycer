/**
 * Only positive death evidence (ESRCH on POSIX) can short-circuit to dead.
 * Even when the OS probe fails, an independent creation stamp can
 * confirm the same process is alive.
 */
import { describe, expect, it } from "vitest";
import { composeAttemptHolderVerdict } from "../host-update-attempt-liveness";
import {
  formatLinuxProcessStartIdentity,
  formatWindowsProcessStartIdentity,
  type ObservedProcessStart,
} from "@traycer/protocol/host/lifecycle/process-start-identity";

const IDENTITY_A = formatLinuxProcessStartIdentity("boot-id-fixed", 100);
const IDENTITY_A_AGAIN = formatLinuxProcessStartIdentity("boot-id-fixed", 100);
const IDENTITY_B = formatLinuxProcessStartIdentity("boot-id-fixed", 200);

if (IDENTITY_A === null || IDENTITY_A_AGAIN === null || IDENTITY_B === null) {
  throw new Error("fixture identity tokens failed to format");
}

function identityObservation(
  identity: string | null,
): ObservedProcessStart | null {
  return identity === null ? null : { kind: "identity", identity };
}

describe("composeAttemptHolderVerdict — tri-state liveness × identity cross product", () => {
  it("dead liveness always short-circuits to dead, regardless of identity comparison", () => {
    expect(
      composeAttemptHolderVerdict(
        "dead",
        IDENTITY_A,
        identityObservation(IDENTITY_A_AGAIN),
      ),
    ).toBe("dead");
    expect(
      composeAttemptHolderVerdict(
        "dead",
        IDENTITY_A,
        identityObservation(IDENTITY_B),
      ),
    ).toBe("dead");
    expect(composeAttemptHolderVerdict("dead", null, null)).toBe("dead");
    expect(composeAttemptHolderVerdict("dead", IDENTITY_A, null)).toBe("dead");
  });

  it("alive liveness + matching identity -> alive-same", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        IDENTITY_A,
        identityObservation(IDENTITY_A_AGAIN),
      ),
    ).toBe("alive-same");
  });

  it("alive liveness + differing identity -> alive-different (a recycled pid)", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        IDENTITY_A,
        identityObservation(IDENTITY_B),
      ),
    ).toBe("alive-different");
  });

  it("alive liveness + an unknown identity comparison (either side null) -> indeterminate, never alive-different", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        null,
        identityObservation(IDENTITY_A),
      ),
    ).toBe("indeterminate");
    expect(composeAttemptHolderVerdict("alive", IDENTITY_A, null)).toBe(
      "indeterminate",
    );
    expect(composeAttemptHolderVerdict("alive", null, null)).toBe(
      "indeterminate",
    );
  });

  it("indeterminate liveness + matching identity -> alive-same — the 'indeterminate counts as alive' invariant", () => {
    expect(
      composeAttemptHolderVerdict(
        "indeterminate",
        IDENTITY_A,
        identityObservation(IDENTITY_A_AGAIN),
      ),
    ).toBe("alive-same");
  });

  it("indeterminate liveness + differing identity -> alive-different", () => {
    expect(
      composeAttemptHolderVerdict(
        "indeterminate",
        IDENTITY_A,
        identityObservation(IDENTITY_B),
      ),
    ).toBe("alive-different");
  });

  it("indeterminate liveness + unknown identity comparison -> indeterminate (the only cell with no positive evidence either way)", () => {
    expect(
      composeAttemptHolderVerdict(
        "indeterminate",
        null,
        identityObservation(IDENTITY_A),
      ),
    ).toBe("indeterminate");
    expect(composeAttemptHolderVerdict("indeterminate", IDENTITY_A, null)).toBe(
      "indeterminate",
    );
    expect(composeAttemptHolderVerdict("indeterminate", null, null)).toBe(
      "indeterminate",
    );
  });
});

// Only a denied Windows read can use WMI creation time in place of the
// exact identity token. Both observations use the same verdict rules.
describe("composeAttemptHolderVerdict — a Windows denied-read observation", () => {
  const WINDOWS_RECORDED_TOKEN = formatWindowsProcessStartIdentity(
    "2026-03-04T05:06:07.1234567Z",
  );
  if (WINDOWS_RECORDED_TOKEN === null) {
    throw new Error("fixture Windows token failed to format");
  }
  // Truncated to six fractional digits, exactly as the recorded token's text
  // is read.
  const WINDOWS_RECORDED_MICROS =
    Date.UTC(2026, 2, 4, 5, 6, 7) * 1000 + 123_456;

  function deniedReadObservation(creationMicros: number): ObservedProcessStart {
    return { kind: "windows-denied-read", creationMicros };
  }

  it("a WMI creation time equal to the recorded token -> alive-same", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        WINDOWS_RECORDED_TOKEN,
        deniedReadObservation(WINDOWS_RECORDED_MICROS),
      ),
    ).toBe("alive-same");
  });

  it("a WMI creation time 2 microseconds later -> alive-different", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        WINDOWS_RECORDED_TOKEN,
        deniedReadObservation(WINDOWS_RECORDED_MICROS + 2),
      ),
    ).toBe("alive-different");
  });

  it("a WMI creation time against a non-Windows recorded identity -> indeterminate (nothing to compare it to)", () => {
    expect(
      composeAttemptHolderVerdict(
        "alive",
        IDENTITY_A,
        deniedReadObservation(WINDOWS_RECORDED_MICROS),
      ),
    ).toBe("indeterminate");
  });
});
