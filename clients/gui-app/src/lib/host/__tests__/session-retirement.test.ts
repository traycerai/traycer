import { describe, expect, it } from "vitest";
import { createSessionRetirementSweep } from "../session-retirement";

/**
 * The sweep compares context references. A fresh object retires the old
 * sessions even when the user ID matches.
 */

interface FakeContext {
  readonly userId: string;
}

function build(initial: FakeContext | null): {
  sweep: () => void;
  setContext: (next: FakeContext | null) => void;
  retireCalls: () => number;
} {
  let current = initial;
  let retires = 0;
  const sweep = createSessionRetirementSweep<FakeContext>({
    currentContext: () => current,
    retire: () => {
      retires += 1;
    },
  });
  return {
    sweep,
    setContext: (next) => {
      current = next;
    },
    retireCalls: () => retires,
  };
}

describe("createSessionRetirementSweep", () => {
  it("does not sweep while the context is unchanged - including repeated change events", () => {
    const contextA: FakeContext = { userId: "user-a" };
    const h = build(contextA);
    // Initial capture protects sessions on the first host-bound event.
    // Token rotation mutates the lease in place, keeping sessions healthy.
    // Availability and directory events also share this onChange path.
    h.sweep();
    expect(h.retireCalls()).toBe(0);
    h.sweep();
    h.sweep();
    expect(h.retireCalls()).toBe(0);
  });

  it("sweeps on sign-out (A -> null)", () => {
    const contextA: FakeContext = { userId: "user-a" };
    const h = build(contextA);
    h.setContext(null);
    h.sweep();
    expect(h.retireCalls()).toBe(1);
  });

  it("sweeps on sign-in from signed-out (null -> A)", () => {
    const h = build(null);
    h.setContext({ userId: "user-a" });
    h.sweep();
    expect(h.retireCalls()).toBe(1);
  });

  it("sweeps on a DIRECT account switch (A -> B, no null intermediate)", () => {
    // Cross-window projection or credential-file reconciliation can switch
    // accounts without an intervening sign-out.
    const h = build({ userId: "user-a" });
    h.setContext({ userId: "user-b" });
    h.sweep();
    expect(h.retireCalls()).toBe(1);
  });

  it("sweeps on a same-user re-sign-in that minted a FRESH context (A -> A')", () => {
    // Even though applySignedIn usually rotates in place, a fresh lease starts
    // a new auth epoch that a user ID comparison would miss.
    const h = build({ userId: "user-a" });
    h.setContext({ userId: "user-a" });
    h.sweep();
    expect(h.retireCalls()).toBe(1);
  });

  it("sweeps once per transition, not once per change event after it", () => {
    const h = build({ userId: "user-a" });
    h.setContext({ userId: "user-b" });
    h.sweep();
    h.sweep();
    h.sweep();
    expect(h.retireCalls()).toBe(1);

    h.setContext(null);
    h.sweep();
    expect(h.retireCalls()).toBe(2);
  });
});
