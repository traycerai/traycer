import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  STALE_ATTEMPT_CLOSED_SUFFIX,
  baseDispatchAckReason,
  dispatchAckReasonClosedStaleAttempt,
  isValidUpdateDispatchAckReason,
} from "../host-update-ack-reason";

/**
 * These dispatch examples check the generator's 64-character wire budget.
 * The grammar also accepts other bases and forms the CLI may never emit.
 */
const BASE_REASONS = [
  "nothing-to-do",
  "record-fail-closed",
  "refused-attempt-gone",
  "refused-attempt-moved",
  "refused-unverifiable",
  "recovered-complete",
  "recovered-failed",
  "intent-not-legal",
  "cohort-disabled",
  // The GUI still checks this wire value even if the CLI no longer emits it.
  "refused-install-changed",
] as const;

describe("dispatch ack reason", () => {
  it("the leaf imports NOTHING from `node:` - the property that makes it renderer-safe", () => {
    // Read the source because Node imports can pass type checks and Node
    // tests but fail in the renderer bundle. The parent uses `node:path`.
    const source = readFileSync(
      new URL("../host-update-ack-reason.ts", import.meta.url),
      "utf8",
    );
    // Comments in this file DISCUSS `node:`, so the test is about imports, not
    // about the characters appearing anywhere.
    const imports = source
      .split("\n")
      .filter((line) => /^\s*(import|export)\b.*\bfrom\s+["']/.test(line));
    expect(imports.filter((line) => line.includes("node:"))).toEqual([]);
  });

  it("the suffix is the one the GENERATOR appends, not a retyped copy", () => {
    // The CLI uses the shared constant. Pin its spelling for wire consumers.
    expect(STALE_ATTEMPT_CLOSED_SUFFIX).toBe("-stale-attempt-closed");
  });

  it.each(BASE_REASONS)(
    "`%s` round-trips through suffix then strip",
    (base) => {
      const suffixed = `${base}${STALE_ATTEMPT_CLOSED_SUFFIX}`;
      // The generator only appends when the result still fits the wire pattern,
      // so a base that does NOT fit would be handed back undecorated and this
      // round trip would be vacuous. Every base reason in play today fits, which
      // is exactly why the value space is ~2N and why an `===` on a literal is
      // the wrong shape.
      expect(isValidUpdateDispatchAckReason(suffixed)).toBe(true);
      expect(baseDispatchAckReason(suffixed)).toBe(base);
      expect(dispatchAckReasonClosedStaleAttempt(suffixed)).toBe(true);
      // Undecorated, the same reason must survive untouched.
      expect(baseDispatchAckReason(base)).toBe(base);
      expect(dispatchAckReasonClosedStaleAttempt(base)).toBe(false);
    },
  );

  it("a reason that is not a suffixed form is returned UNCHANGED", () => {
    // The half that keeps this from being a blunt string edit: stripping must
    // be conditional, or every consumer silently loses characters.
    expect(baseDispatchAckReason("")).toBe("");
    // Contains the words but does not END with the suffix.
    expect(baseDispatchAckReason("stale-attempt-closed-but-not-a-suffix")).toBe(
      "stale-attempt-closed-but-not-a-suffix",
    );
  });

  it("the suffixed form of `recovered-complete` is PRODUCIBLE, which is why a literal was the wrong shape", () => {
    // The grammar admits this form within 64 characters. The CLI decorates
    // selector results, while `recovered-complete` comes from the later
    // projection of a terminal segment.
    const suffixed = `recovered-complete${STALE_ATTEMPT_CLOSED_SUFFIX}`;
    expect(suffixed).toHaveLength(39);
  });
});
