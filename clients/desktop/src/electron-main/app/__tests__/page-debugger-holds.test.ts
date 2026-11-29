import { describe, expect, it } from "vitest";
import {
  holdPageDebugger,
  isAttachedOutsideHolds,
  type HoldableDebugger,
  type PageDebuggerHold,
} from "../page-debugger-holds";

class FakeHoldDebugger implements HoldableDebugger {
  attached = false;
  readonly attachCalls: string[] = [];
  detachCalls = 0;
  onCalls = 0;
  private listener: (() => void) | null = null;

  isAttached(): boolean {
    return this.attached;
  }

  attach(protocolVersion: string): void {
    this.attachCalls.push(protocolVersion);
    this.attached = true;
  }

  detach(): void {
    this.detachCalls += 1;
    this.attached = false;
    this.listener?.();
  }

  on(event: "detach", listener: () => void): void {
    void event;
    this.onCalls += 1;
    this.listener = listener;
  }

  /** A detach this hold did not ask for: DevTools, or the page going away. */
  externalDetach(): void {
    this.attached = false;
    this.listener?.();
  }
}

function hold(debuggerApi: FakeHoldDebugger): PageDebuggerHold {
  const claimed = holdPageDebugger(debuggerApi);
  if (claimed === null) throw new Error("hold did not attach");
  return claimed;
}

describe("page debugger holds", () => {
  it("shares one attachment across holds and reattaches after an outside detach", () => {
    const debuggerApi = new FakeHoldDebugger();
    const first = hold(debuggerApi);
    const second = hold(debuggerApi);

    expect(debuggerApi.attachCalls).toEqual(["1.3"]);
    expect(debuggerApi.onCalls).toBe(1);
    expect(debuggerApi.isAttached()).toBe(true);

    first.release();
    expect(debuggerApi.isAttached()).toBe(true);
    expect(debuggerApi.detachCalls).toBe(0);

    debuggerApi.externalDetach();
    expect(debuggerApi.isAttached()).toBe(false);
    expect(second.ensureAttached()).toBe(true);
    expect(debuggerApi.attachCalls).toEqual(["1.3", "1.3"]);
    expect(debuggerApi.isAttached()).toBe(true);

    second.release();
    expect(debuggerApi.detachCalls).toBe(1);
    expect(debuggerApi.isAttached()).toBe(false);
  });

  it("reports an attachment these holds did not make", () => {
    const untouched = new FakeHoldDebugger();
    expect(isAttachedOutsideHolds(untouched)).toBe(false);

    const outside = new FakeHoldDebugger();
    outside.attached = true;
    expect(isAttachedOutsideHolds(outside)).toBe(true);

    const owned = new FakeHoldDebugger();
    hold(owned);
    expect(isAttachedOutsideHolds(owned)).toBe(false);

    owned.externalDetach();
    expect(isAttachedOutsideHolds(owned)).toBe(false);
    owned.attached = true;
    expect(isAttachedOutsideHolds(owned)).toBe(true);
  });

  it("detaches on release only an attachment this hold made", () => {
    const preattached = new FakeHoldDebugger();
    preattached.attached = true;
    const preexisting = hold(preattached);
    expect(preattached.attachCalls).toEqual([]);
    preexisting.release();
    expect(preattached.detachCalls).toBe(0);
    expect(preattached.isAttached()).toBe(true);

    const replaced = new FakeHoldDebugger();
    const claimed = hold(replaced);
    replaced.externalDetach();
    replaced.attached = true;
    claimed.release();
    expect(replaced.detachCalls).toBe(0);
    expect(replaced.isAttached()).toBe(true);
  });
});
