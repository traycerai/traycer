import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createArtifactBodyConvergence,
  type BodyProgressDestination,
  type BodyProgressProducer,
  type BodyProgressResult,
} from "../artifact-body-convergence";

interface Cut {
  readonly id: string;
}

interface Proof {
  readonly id: string;
}

interface PlaceCall {
  readonly proof: Proof;
  readonly cuts: readonly Cut[];
  readonly signal: AbortSignal;
  readonly onCovered: (cuts: readonly Cut[]) => void;
  readonly resolve: (result: BodyProgressResult) => void;
}

class FakeDestination implements BodyProgressDestination<Cut, Proof> {
  readonly log: string[] = [];
  readonly placeCalls: PlaceCall[] = [];
  readonly listeners = new Set<(producer: BodyProgressProducer) => void>();
  demand: object | null = {};
  proof: Proof | null = { id: "proof-1" };
  unreadable: string | null = null;
  rotateDemandOnAcquire: (() => void) | null = null;
  placeBehavior:
    | ((pending: Promise<BodyProgressResult>) => Promise<BodyProgressResult>)
    | null = null;
  unsubscribeCount = 0;
  acquireCount = 0;
  releaseCount = 0;

  subscribe(wake: (producer: BodyProgressProducer) => void): () => void {
    this.log.push("subscribe");
    this.listeners.add(wake);
    return () => {
      this.unsubscribeCount += 1;
      this.listeners.delete(wake);
    };
  }

  read(): { readonly demand: object | null; readonly proof: Proof | null } {
    this.log.push("read");
    return { demand: this.demand, proof: this.proof };
  }

  readUnreadable(): string | null {
    return this.unreadable;
  }

  acquire(): () => void {
    this.acquireCount += 1;
    const acquisition = this.acquireCount;
    this.log.push(`acquire-${acquisition}`);
    let released = false;
    this.rotateDemandOnAcquire?.();
    return () => {
      if (released) return;
      released = true;
      this.releaseCount += 1;
      this.log.push(`release-${acquisition}`);
    };
  }

  place(
    proof: Proof,
    cuts: readonly Cut[],
    signal: AbortSignal,
    onCovered: (cuts: readonly Cut[]) => void,
  ): Promise<BodyProgressResult> {
    this.log.push(`place-${proof.id}`);
    let resolveCall!: (result: BodyProgressResult) => void;
    const recorded = new Promise<BodyProgressResult>((resolve) => {
      resolveCall = resolve;
    });
    const call: PlaceCall = {
      proof,
      cuts: [...cuts],
      signal,
      onCovered,
      resolve: resolveCall,
    };
    this.placeCalls.push(call);
    return this.placeBehavior?.(recorded) ?? recorded;
  }

  emit(producer: BodyProgressProducer): void {
    for (const wake of [...this.listeners]) wake(producer);
  }
}

function createRegistry() {
  const retired: Cut[] = [];
  const failures: unknown[] = [];
  const unreadable: (string | null)[] = [];
  const registry = createArtifactBodyConvergence<Cut, Proof>({
    retireCut: (cut) => retired.push(cut),
    reportFailure: (cause) => failures.push(cause),
    onUnreadableChanged: (content) => unreadable.push(content),
  });
  return { registry, retired, failures, unreadable };
}

describe("artifact body convergence", () => {
  it("subscribes before the initial read and acts on proof already held", () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    const cut = { id: "already-owed" };

    registry.add(cut);
    registry.repoint(destination);

    expect(destination.log.indexOf("subscribe")).toBeLessThan(
      destination.log.indexOf("read"),
    );
    expect(destination.placeCalls).toHaveLength(1);
    expect(destination.placeCalls[0]?.cuts).toEqual([cut]);
    expect(destination.acquireCount).toBe(1);
  });

  it("drives owed cuts without a view or a last-view callback", () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();

    registry.repoint(destination);
    registry.add({ id: "viewless-cut" });

    expect(destination.placeCalls).toHaveLength(1);
    expect(destination.placeCalls[0]?.cuts.map(({ id }) => id)).toEqual([
      "viewless-cut",
    ]);
  });

  it("stops placing a withdrawn cut at once, unsettled, and goes on with the others", () => {
    const { registry, retired } = createRegistry();
    const destination = new FakeDestination();
    const withdrawn = { id: "withdrawn" };
    const other = { id: "other" };
    registry.add(withdrawn);
    registry.add(other);
    registry.repoint(destination);
    const staged = destination.placeCalls[0];

    registry.withdraw([withdrawn]);

    expect(staged.signal.aborted).toBe(true);
    expect(destination.placeCalls.at(-1)?.cuts).toEqual([other]);
    expect(registry.cuts()).toEqual([other]);
    expect(retired).toEqual([]);

    registry.withdraw([other]);
    expect(destination.releaseCount).toBe(1);
    expect(retired).toEqual([]);
  });

  it("waits on temporary same-handle ineligibility and acts on its demand wake", () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    destination.demand = null;
    registry.add({ id: "temporarily-ineligible-cut" });
    registry.repoint(destination);

    expect(destination.acquireCount).toBe(0);
    expect(destination.placeCalls).toHaveLength(0);
    destination.demand = {};
    destination.emit("demand");

    expect(destination.acquireCount).toBe(1);
    expect(destination.placeCalls).toHaveLength(1);
  });

  it("supersedes an obsolete promise that never resolves", () => {
    const { registry } = createRegistry();
    const oldDestination = new FakeDestination();
    const nextDestination = new FakeDestination();
    registry.add({ id: "pending-cut" });
    registry.repoint(oldDestination);

    const obsolete = oldDestination.placeCalls[0];
    expect(obsolete).toBeDefined();
    registry.repoint(nextDestination);

    expect(obsolete.signal.aborted).toBe(true);
    expect(nextDestination.placeCalls).toHaveLength(1);
    expect(oldDestination.releaseCount).toBe(1);
    expect(nextDestination.releaseCount).toBe(0);
  });

  it("acquires a replacement demand before releasing the exact overlapping grant", () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    registry.add({ id: "overlap-cut" });
    registry.repoint(destination);
    const oldAttempt = destination.placeCalls[0];
    const firstReleaseIndex = destination.log.indexOf("release-1");

    destination.demand = {};
    destination.emit("demand");

    const secondAcquireIndex = destination.log.indexOf("acquire-2");
    expect(secondAcquireIndex).toBeGreaterThanOrEqual(0);
    expect(firstReleaseIndex).toBe(-1);
    expect(destination.log.indexOf("release-1")).toBeGreaterThan(
      secondAcquireIndex,
    );
    expect(oldAttempt.signal.aborted).toBe(true);
    expect(destination.placeCalls).toHaveLength(2);

    registry.repoint(null);
    expect(destination.releaseCount).toBe(2);
  });

  it("does not place against a demand that rotates during acquire on the same port", () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    const newProof = { id: "proof-after-acquire" };
    destination.rotateDemandOnAcquire = () => {
      destination.rotateDemandOnAcquire = null;
      destination.demand = {};
      destination.proof = newProof;
    };
    registry.add({ id: "rotating-demand-cut" });
    registry.repoint(destination);

    expect(destination.acquireCount).toBe(2);
    expect(destination.releaseCount).toBe(1);
    expect(destination.placeCalls).toHaveLength(1);
    expect(destination.placeCalls[0]?.proof).toBe(newProof);
    expect(destination.log.indexOf("release-1")).toBeLessThan(
      destination.log.indexOf(`place-${newProof.id}`),
    );
  });

  it("does not retry a blocked placement on a synchronous unchanged-proof wake", async () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    const unchangedProof = destination.proof;
    destination.placeBehavior = (pending) => {
      if (destination.placeCalls.length === 1) {
        destination.emit("proof");
        return Promise.resolve({ kind: "blocked" });
      }
      return pending;
    };
    registry.add({ id: "blocked-cut" });
    registry.repoint(destination);
    await Promise.resolve();
    await Promise.resolve();

    expect(destination.placeCalls).toHaveLength(1);
    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(1);

    destination.proof = { id: "new-proof" };
    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(2);
    expect(destination.placeCalls[0]?.proof).toBe(unchangedProof);
    expect(destination.placeCalls[1]?.proof).toBe(destination.proof);
  });

  it("reports a synchronous place throw and retries on a later host frame", () => {
    const { registry, failures } = createRegistry();
    const destination = new FakeDestination();
    const failure = new Error("stage failed");
    destination.placeBehavior = () => {
      if (destination.placeCalls.length === 1) throw failure;
      return new Promise<BodyProgressResult>(() => {});
    };
    registry.add({ id: "throwing-cut" });
    registry.repoint(destination);

    expect(failures).toEqual([failure]);
    destination.emit("capture");
    expect(destination.placeCalls).toHaveLength(1);
    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(2);
  });

  it("retries an ambiguous admission refusal when admission recovers before the answer", async () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    let secondAttempt!: () => void;
    const secondAttemptReached = new Promise<void>((resolve) => {
      secondAttempt = resolve;
    });
    destination.placeBehavior = (pending) => {
      if (destination.placeCalls.length === 1) {
        destination.emit("admission");
        return Promise.resolve({ kind: "wait", for: "authority" });
      }
      secondAttempt();
      return pending;
    };
    registry.add({ id: "admission-recovered-cut" });
    registry.repoint(destination);
    await secondAttemptReached;
    expect(destination.placeCalls).toHaveLength(2);
  });

  it("names an unreadable body, keeps its cuts, and reads it again on a host frame but not on a capture, an admission or coverage", async () => {
    const { registry, retired, unreadable } = createRegistry();
    const destination = new FakeDestination();
    const cut = { id: "unreadable-cut" };
    registry.add(cut);
    registry.repoint(destination);
    destination.placeCalls[0]?.resolve({
      kind: "unreadable",
      content: 'node "hostWidget"',
    });
    await Promise.resolve();

    expect(registry.progressForTests()).toEqual({
      hasDemand: true,
      placing: false,
      awaiting: "unreadable",
      observing: true,
      unreadable: 'node "hostWidget"',
    });
    expect(unreadable).toEqual(['node "hostWidget"']);
    expect(registry.cuts()).toEqual([cut]);
    expect(retired).toEqual([]);

    // Neither a capture nor any other named prerequisite reads it again.
    for (const producer of ["capture", "admission", "coverage"] as const)
      destination.emit(producer);
    expect(destination.placeCalls).toHaveLength(1);

    // A host frame for the body does. An attempt that gets past the read
    // ends the verdict.
    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(2);
    expect(registry.progressForTests()?.unreadable).toBe('node "hostWidget"');
    destination.placeCalls[1]?.resolve({ kind: "wait", for: "coverage" });
    await Promise.resolve();
    expect(registry.progressForTests()).toMatchObject({
      awaiting: "coverage",
      unreadable: null,
    });
    expect(unreadable).toEqual(['node "hostWidget"', null]);
  });

  it("reads an unreadable body again on a demand change and on a repoint, and keeps a verdict found again", async () => {
    const { registry, retired, unreadable } = createRegistry();
    const destination = new FakeDestination();
    const cut = { id: "unreadable-outgoing-cut" };
    registry.add(cut);
    registry.repoint(destination);
    destination.placeCalls[0]?.resolve({
      kind: "unreadable",
      content: 'node "hostWidget"',
    });
    await Promise.resolve();
    expect(registry.progressForTests()?.awaiting).toBe("unreadable");

    // A new demand incarnation, noticed on the next wake of any kind.
    destination.demand = {};
    destination.emit("capture");
    expect(destination.placeCalls).toHaveLength(2);
    // The content is in what this window holds, not in the seed, so the
    // attempt finds it again and the verdict stays.
    destination.placeCalls[1]?.resolve({
      kind: "unreadable",
      content: 'node "hostWidget"',
    });
    await Promise.resolve();
    expect(registry.progressForTests()).toMatchObject({
      awaiting: "unreadable",
      unreadable: 'node "hostWidget"',
    });

    const next = new FakeDestination();
    registry.repoint(next);
    expect(next.placeCalls).toHaveLength(1);
    expect(registry.progressForTests()?.unreadable).toBe('node "hostWidget"');
    next.placeCalls[0]?.resolve({
      kind: "unreadable",
      content: 'node "hostWidget"',
    });
    await Promise.resolve();
    expect(registry.progressForTests()).toMatchObject({
      awaiting: "unreadable",
      unreadable: 'node "hostWidget"',
    });
    expect(registry.cuts()).toEqual([cut]);
    expect(retired).toEqual([]);
    expect(unreadable).toEqual(['node "hostWidget"']);
  });

  it("names a refused seed as unreadable while the destination has no proof", () => {
    const { registry, unreadable } = createRegistry();
    const destination = new FakeDestination();
    destination.proof = null;
    destination.unreadable = 'node "hostWidget"';
    registry.add({ id: "refused-seed-cut" });
    registry.repoint(destination);

    expect(destination.placeCalls).toHaveLength(0);
    expect(registry.progressForTests()).toMatchObject({
      awaiting: "unreadable",
      unreadable: 'node "hostWidget"',
    });
    expect(unreadable).toEqual(['node "hostWidget"']);

    destination.unreadable = null;
    destination.proof = { id: "readable-seed" };
    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(1);
  });

  it("clears the verdict when the last owed cut retires", async () => {
    const { registry, unreadable } = createRegistry();
    const destination = new FakeDestination();
    const cut = { id: "retired-while-unreadable" };
    registry.add(cut);
    registry.repoint(destination);
    destination.placeCalls[0]?.resolve({
      kind: "unreadable",
      content: 'mark "hostHighlight"',
    });
    await Promise.resolve();

    registry.retire([cut]);
    expect(registry.progressForTests()).toBeNull();
    expect(unreadable).toEqual(['mark "hostHighlight"', null]);
  });

  it("rechecks the same proof when its named prerequisite wakes", async () => {
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    registry.add({ id: "capture-wait" });
    registry.repoint(destination);
    destination.placeCalls[0]?.resolve({ kind: "wait", for: "capture" });
    await Promise.resolve();

    expect(destination.placeCalls).toHaveLength(1);
    destination.emit("capture");

    expect(destination.placeCalls).toHaveLength(2);
    expect(destination.placeCalls[1]?.proof).toBe(destination.proof);
  });

  it("retries an unplaced cut only when new work or a proof frame arrives", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { registry } = createRegistry();
    const destination = new FakeDestination();
    const proof = destination.proof;
    const placements: Promise<BodyProgressResult>[] = [];
    destination.placeBehavior = (pending) => {
      placements.push(pending);
      return pending;
    };
    const first = { id: "unplaced-cut" };
    const second = { id: "new-cut" };
    const third = { id: "new-cut-during-placement" };
    registry.add(first);
    registry.repoint(destination);
    destination.placeCalls[0].resolve({ kind: "unplaced" });
    await placements[0];

    expect(registry.progressForTests()).toMatchObject({
      placing: false,
      awaiting: "unplaced",
    });
    destination.emit("capture");
    registry.add(first);
    expect(vi.getTimerCount()).toBe(0);
    expect(destination.placeCalls).toHaveLength(1);

    registry.add(second);
    expect(destination.placeCalls.map(({ cuts }) => cuts)).toEqual([
      [first],
      [first, second],
    ]);
    registry.add(third);
    destination.emit("capture");
    expect(destination.placeCalls).toHaveLength(2);
    expect(destination.placeCalls[1].signal.aborted).toBe(false);
    destination.placeCalls[1].resolve({ kind: "unplaced" });
    await placements[1];

    expect(destination.placeCalls.slice(2).map(({ cuts }) => cuts)).toEqual([
      [first, second, third],
    ]);
    destination.placeCalls[2].resolve({ kind: "unplaced" });
    await placements[2];
    destination.emit("capture");
    expect(destination.placeCalls).toHaveLength(3);

    destination.emit("proof");
    expect(destination.placeCalls).toHaveLength(4);
    expect(destination.placeCalls[3].proof).toBe(proof);
    expect(destination.placeCalls[3].cuts).toEqual([first, second, third]);
    destination.placeCalls[3].resolve({ kind: "unplaced" });
    await placements[3];
    expect(destination.placeCalls).toHaveLength(4);
    expect(destination.acquireCount).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retires exact coverage once and preserves a later edit", async () => {
    const { registry, retired } = createRegistry();
    const destination = new FakeDestination();
    const covered = { id: "covered-cut" };
    const later = { id: "later-cut" };
    registry.add(covered);
    registry.repoint(destination);

    destination.placeCalls[0]?.resolve({ kind: "wait", for: "coverage" });
    await Promise.resolve();
    destination.emit("coverage");
    expect(destination.placeCalls).toHaveLength(2);
    registry.retire([covered]);
    registry.retire([covered]);

    expect(retired).toEqual([covered]);
    registry.add(later);
    expect(destination.placeCalls.at(-1)?.cuts).toEqual([later]);
  });

  it("tears down only after the final scoped cut retires", () => {
    const { registry, retired } = createRegistry();
    const destination = new FakeDestination();
    const first = { id: "scope-a" };
    const second = { id: "scope-b" };
    registry.add(first);
    registry.add(second);
    registry.repoint(destination);

    registry.retire([first]);
    expect(retired).toEqual([first]);
    expect(destination.unsubscribeCount).toBe(0);
    expect(destination.releaseCount).toBe(0);

    registry.retire([second]);
    expect(retired).toEqual([first, second]);
    expect(destination.unsubscribeCount).toBe(1);
    expect(destination.releaseCount).toBe(1);
  });

  it("parks cuts on transient authority loss and disposes only the terminal scope", async () => {
    const { registry, retired } = createRegistry();
    const firstDestination = new FakeDestination();
    const recoveredDestination = new FakeDestination();
    const parked = { id: "transient-authority-cut" };
    const unrelated = { id: "other-scope-cut" };
    registry.add(parked);
    registry.repoint(firstDestination);

    registry.repoint(null);
    expect(retired).toEqual([]);
    expect(firstDestination.unsubscribeCount).toBe(1);
    expect(firstDestination.releaseCount).toBe(1);

    registry.repoint(recoveredDestination);
    expect(recoveredDestination.placeCalls[0]?.cuts).toEqual([parked]);
    registry.add(unrelated);
    recoveredDestination.placeCalls[0]?.resolve({
      kind: "wait",
      for: "capture",
    });
    await Promise.resolve();
    expect(recoveredDestination.placeCalls[1]?.cuts).toEqual([
      parked,
      unrelated,
    ]);

    registry.retire([parked]);
    expect(retired).toEqual([parked]);
    expect(recoveredDestination.unsubscribeCount).toBe(0);
    recoveredDestination.placeCalls[1]?.resolve({
      kind: "wait",
      for: "capture",
    });
    await Promise.resolve();
    recoveredDestination.emit("capture");
    expect(recoveredDestination.placeCalls[2]?.cuts).toEqual([unrelated]);

    registry.retire([unrelated]);
    expect(retired).toEqual([parked, unrelated]);
    expect(recoveredDestination.unsubscribeCount).toBe(1);
    expect(recoveredDestination.releaseCount).toBe(1);
  });

  it("ignores stale coverage and retires only cuts staged by the current attempt", async () => {
    const { registry, retired } = createRegistry();
    const oldDestination = new FakeDestination();
    const currentDestination = new FakeDestination();
    const staged = { id: "staged-cut" };
    const later = { id: "later-cut" };
    registry.add(staged);
    registry.repoint(oldDestination);
    const staleCoverage = oldDestination.placeCalls[0].onCovered;

    registry.repoint(currentDestination);
    const currentCall = currentDestination.placeCalls[0];
    registry.add(later);
    currentCall.resolve({ kind: "wait", for: "coverage" });
    await Promise.resolve();

    staleCoverage([staged]);
    expect(retired).toEqual([]);
    currentCall.onCovered([staged, later]);
    expect(retired).toEqual([staged]);
    expect(currentDestination.unsubscribeCount).toBe(0);
    expect(currentDestination.releaseCount).toBe(0);

    registry.retire([later]);
    expect(retired).toEqual([staged, later]);
    expect(currentDestination.unsubscribeCount).toBe(1);
    expect(currentDestination.releaseCount).toBe(1);
  });
});
