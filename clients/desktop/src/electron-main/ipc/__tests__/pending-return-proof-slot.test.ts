import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { PendingReturnProofSlot } from "../pending-return-proof-slot";

class Document extends EventEmitter {
  readonly mainFrame = {};
  constructor(readonly id: number) {
    super();
  }
  isDestroyed(): boolean {
    return false;
  }
}

describe("pending return proof ownership", () => {
  it("invalidates the exact changed source across documents without touching another send", () => {
    const slots = new PendingReturnProofSlot<{ readonly id: string }>();
    const a = new Document(1);
    const b = new Document(2);
    const first = slots.begin(a, a.mainFrame, "a", "store/a");
    const other = slots.begin(a, a.mainFrame, "b", "store/b");
    const sibling = slots.begin(b, b.mainFrame, "a", "store/a");
    if (first === null || other === null || sibling === null)
      throw new Error("missing slot");
    const staleToken = first.publish({ id: "old" });
    const otherToken = other.publish({ id: "other" });
    const siblingToken = sibling.publish({ id: "sibling" });
    if (staleToken === null || otherToken === null || siblingToken === null)
      throw new Error("missing token");
    slots.invalidate(["store/a"], false);
    expect(first.isCurrent()).toBe(false);
    expect(sibling.isCurrent()).toBe(false);
    expect(slots.take(a, a.mainFrame, "a", staleToken)).toBeNull();
    expect(slots.take(b, b.mainFrame, "a", siblingToken)).toBeNull();
    expect(slots.take(a, a.mainFrame, "b", otherToken)).toEqual({
      id: "other",
    });
    slots.dispose();
  });

  it("invalidates a driver proof when either exact member of its pair changes", () => {
    const slots = new PendingReturnProofSlot<{ readonly id: string }>();
    const document = new Document(4);
    const first = slots.beginPair(
      document,
      document.mainFrame,
      "a",
      "pending/a",
      "stage/a",
    );
    const other = slots.beginPair(
      document,
      document.mainFrame,
      "b",
      "pending/b",
      "stage/b",
    );
    if (first === null || other === null) throw new Error("missing pair");
    const token = first.publish({ id: "a" });
    const otherToken = other.publish({ id: "b" });
    if (token === null || otherToken === null) throw new Error("missing token");
    expect(slots.read(document, document.mainFrame, "a", token)).toEqual({
      id: "a",
    });
    slots.invalidate(["stage/a"], false);
    expect(slots.read(document, document.mainFrame, "a", token)).toBeNull();
    expect(slots.read(document, document.mainFrame, "b", otherToken)).toEqual({
      id: "b",
    });
    slots.invalidate(["pending/b"], false);
    expect(
      slots.read(document, document.mainFrame, "b", otherToken),
    ).toBeNull();
    expect(document.listenerCount("did-start-navigation")).toBe(0);
  });

  it("does not replace a concurrent operation while publishing a confirmed successor", () => {
    const slots = new PendingReturnProofSlot<{ readonly id: string }>();
    const document = new Document(5);
    const current = slots.beginPair(
      document,
      document.mainFrame,
      "a",
      "pending/a",
      "stage/a",
    );
    if (current === null) throw new Error("missing current slot");
    const token = current.publish({ id: "current" });
    if (token === null) throw new Error("missing token");
    expect(
      slots.beginPairIfAbsent(
        document,
        document.mainFrame,
        "a",
        "pending/a",
        "stage/a",
      ),
    ).toBeNull();
    expect(slots.read(document, document.mainFrame, "a", token)).toEqual({
      id: "current",
    });
    expect(slots.take(document, document.mainFrame, "a", token)).toEqual({
      id: "current",
    });
    const successor = slots.beginPairIfAbsent(
      document,
      document.mainFrame,
      "a",
      "pending/a",
      "stage/a",
    );
    if (successor === null) throw new Error("missing successor");
    const next = successor.publish({ id: "confirmed" });
    if (next === null) throw new Error("missing successor token");
    expect(slots.read(document, document.mainFrame, "a", next)).toEqual({
      id: "confirmed",
    });
    expect(
      slots.begin(document, document.mainFrame, "a", "pending/a"),
    ).toBeNull();
    expect(
      slots.beginPair(
        document,
        document.mainFrame,
        "a",
        "pending/a",
        "stage/a",
      ),
    ).toBeNull();
    expect(slots.read(document, document.mainFrame, "a", next)).toEqual({
      id: "confirmed",
    });
    slots.invalidate(["stage/a"], false);
    expect(slots.read(document, document.mainFrame, "a", next)).toBeNull();
    expect(
      slots.begin(document, document.mainFrame, "a", "pending/a"),
    ).not.toBeNull();
    slots.dispose();
  });

  it("keeps a replacement against stale cancellation and clears active slots on a store-wide change", () => {
    const slots = new PendingReturnProofSlot<{ readonly id: string }>();
    const document = new Document(3);
    const old = slots.begin(document, document.mainFrame, "a", "store/a");
    if (old === null) throw new Error("missing slot");
    const oldToken = old.publish({ id: "old" });
    const fresh = slots.begin(document, document.mainFrame, "a", "store/a");
    if (fresh === null || oldToken === null)
      throw new Error("missing replacement");
    const freshToken = fresh.publish({ id: "fresh" });
    if (freshToken === null) throw new Error("missing token");
    old.cancel();
    expect(slots.take(document, document.mainFrame, "a", oldToken)).toBeNull();
    expect(fresh.isCurrent()).toBe(true);
    slots.invalidate([], true);
    expect(
      slots.take(document, document.mainFrame, "a", freshToken),
    ).toBeNull();
    expect(document.listenerCount("did-start-navigation")).toBe(0);
  });
});
