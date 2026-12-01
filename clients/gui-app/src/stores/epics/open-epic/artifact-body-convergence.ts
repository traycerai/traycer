import type { HeldArtifactBody } from "./session-registry";
import type { OpenEpicStoreHandle } from "./store";

/**
 * The lifecycle of one owed logical body. The registry supplies cut ownership
 * and the eligible handle; the destination supplies physical demand and proof.
 */
export type BodyProgressProducer =
  | "demand"
  | "proof"
  | "capture"
  | "admission"
  | "coverage";

export type BodyProgressResult =
  | { readonly kind: "wait"; readonly for: BodyProgressProducer }
  | { readonly kind: "blocked" };

export interface BodyProgressHeldContext {
  getHeldBody(): HeldArtifactBody | null;
  adoptHeldBody(held: HeldArtifactBody, publish: () => void): boolean;
  readCarrySources(): readonly OpenEpicStoreHandle[];
  retireCoveredSource(source: OpenEpicStoreHandle): void;
}

export interface BodyProgressDestination<Cut, Proof, Origin = never> {
  subscribe(wake: (producer: BodyProgressProducer) => void): () => void;
  /** Values retain identity for the same demand incarnation and exact proof. */
  read(): { readonly demand: object | null; readonly proof: Proof | null };
  /** Starts acquisition; the release belongs to this acquisition alone. */
  acquire(): () => void;
  place(
    proof: Proof,
    cuts: readonly Cut[],
    signal: AbortSignal,
    onCovered: (cuts: readonly Cut[]) => void,
    getOrigin: (cut: Cut) => Origin | undefined,
  ): Promise<BodyProgressResult>;
}

interface BodyProgressScope<Cut, Proof, Origin> {
  readonly destination: BodyProgressDestination<Cut, Proof, Origin>;
  readonly wakes: Set<BodyProgressProducer>;
  unsubscribe: (() => void) | null;
  demand: { readonly identity: object; readonly release: () => void } | null;
  proof: Proof | null;
  proofEpoch: number;
  attempt: AbortController | null;
  awaiting: BodyProgressProducer | "blocked" | null;
  observing: boolean;
  changed: boolean;
}

export interface ArtifactBodyConvergence<Cut, Proof, Origin> {
  add(cut: Cut): void;
  setTakeoverPending(pending: boolean): void;
  repoint(
    destination: BodyProgressDestination<Cut, Proof, Origin> | null,
  ): void;
  cuts(): readonly Cut[];
  notify(producer: BodyProgressProducer): void;
  retire(cuts: readonly Cut[]): void;
  progressForTests(): BodyProgressStatus | null;
}

export interface BodyProgressStatus {
  readonly hasDemand: boolean;
  readonly placing: boolean;
  readonly awaiting: BodyProgressProducer | "blocked" | null;
  readonly observing: boolean;
}

export function createArtifactBodyConvergence<
  Cut extends object,
  Proof extends object,
  Origin = never,
>(options: {
  readonly retireCut: (cut: Cut) => void;
  readonly reportFailure: (cause: unknown) => void;
  readonly onDemandAcquired?: () => void;
  readonly getOrigin?: (cut: Cut) => Origin | undefined;
}): ArtifactBodyConvergence<Cut, Proof, Origin> {
  const owed = new Set<Cut>();
  let takeoverPending = false;
  type Scope = BodyProgressScope<Cut, Proof, Origin>;
  type Destination = BodyProgressDestination<Cut, Proof, Origin>;
  let destination: Destination | null = null;
  let current: Scope | null = null;
  let scopeRevision = 0;

  function endAttempt(scope: Scope): void {
    const attempt = scope.attempt;
    scope.attempt = null;
    attempt?.abort();
  }

  function settleAttempt(
    scope: Scope,
    attempt: AbortController,
    result: BodyProgressResult,
  ): void {
    if (current !== scope || scope.attempt !== attempt) return;
    scope.attempt = null;
    scope.awaiting = result.kind === "wait" ? result.for : "blocked";
    wake(scope);
  }

  async function place(
    scope: Scope,
    attempt: AbortController,
    proof: Proof,
  ): Promise<void> {
    let result: BodyProgressResult;
    const stagedCuts = new Set(owed);
    const { proofEpoch } = scope;
    try {
      result = await scope.destination.place(
        proof,
        Array.from(stagedCuts),
        attempt.signal,
        (covered) => {
          if (
            current === scope &&
            scope.proofEpoch === proofEpoch &&
            !attempt.signal.aborted
          ) {
            retire(covered.filter((cut) => stagedCuts.has(cut)));
          }
        },
        (cut) => (stagedCuts.has(cut) ? options.getOrigin?.(cut) : undefined),
      );
    } catch (cause: unknown) {
      if (current !== scope || scope.attempt !== attempt) return;
      options.reportFailure(cause);
      result = { kind: "blocked" };
    }
    settleAttempt(scope, attempt, result);
  }

  function replaceDemand(scope: Scope, demand: object | null): void {
    const previous = scope.demand;
    scope.demand = null;
    scope.proofEpoch += 1;
    endAttempt(scope);
    scope.awaiting = null;
    try {
      if (current !== scope || demand === null) return;
      const release = scope.destination.acquire();
      if (current !== scope) release();
      else scope.demand = { identity: demand, release };
    } finally {
      previous?.release();
    }
  }

  function readWithDemand(scope: Scope) {
    const before = scope.destination.read();
    if (current !== scope) return null;
    if ((scope.demand?.identity ?? null) === before.demand) return before;
    replaceDemand(scope, before.demand);
    if (current !== scope) return null;
    const after = scope.destination.read();
    if ((scope.demand?.identity ?? null) === after.demand) return after;
    scope.changed = true;
    return null;
  }

  function refreshProof(
    scope: Scope,
    demand: object | null,
    proof: Proof | null,
  ): boolean {
    if (scope.proof === proof) return true;
    scope.proof = proof;
    scope.proofEpoch += 1;
    endAttempt(scope);
    scope.awaiting = null;
    if (current !== scope) return false;
    const afterAbort = scope.destination.read();
    if (afterAbort.demand === demand && afterAbort.proof === proof) return true;
    scope.changed = true;
    return false;
  }

  function reconcile(scope: Scope): void {
    const facts = readWithDemand(scope);
    if (facts === null) return;
    const { demand, proof } = facts;
    if (demand !== null) options.onDemandAcquired?.();
    if (current !== scope || scope.changed) return;
    if (!refreshProof(scope, demand, proof) || current !== scope) return;
    if (scope.attempt !== null) return;
    if (demand === null) {
      scope.awaiting = "demand";
      scope.wakes.clear();
      return;
    }
    if (proof === null) {
      scope.awaiting = "proof";
      scope.wakes.clear();
      return;
    }
    if (
      scope.awaiting === "blocked" ||
      (scope.awaiting !== null &&
        !scope.wakes.has(scope.awaiting) &&
        !scope.wakes.has("proof"))
    ) {
      return;
    }

    scope.wakes.clear();
    scope.awaiting = null;
    const attempt = new AbortController();
    scope.attempt = attempt;
    void place(scope, attempt, proof);
  }

  function wake(scope: Scope): void {
    scope.changed = true;
    if (scope.observing) return;
    scope.observing = true;
    try {
      while (scope.changed && current === scope) {
        scope.changed = false;
        reconcile(scope);
      }
    } finally {
      scope.observing = false;
    }
  }

  function updateScope(): void {
    const hasWork = () => takeoverPending || owed.size > 0;
    const next = hasWork() ? destination : null;
    if ((current?.destination ?? null) === next) return;
    const previous = current;
    const revision = ++scopeRevision;
    current = null;
    if (previous !== null) {
      previous.unsubscribe?.();
      endAttempt(previous);
    }
    try {
      if (
        next === null ||
        next !== destination ||
        !hasWork() ||
        revision !== scopeRevision
      ) {
        return;
      }
      const scope: Scope = {
        destination: next,
        wakes: new Set(),
        demand: null,
        proof: null,
        proofEpoch: 0,
        attempt: null,
        awaiting: null,
        observing: true,
        changed: false,
        unsubscribe: null,
      };
      current = scope;
      const unsubscribe = next.subscribe((producer) => {
        if (current !== scope) return;
        scope.wakes.add(producer);
        wake(scope);
      });
      if (current !== scope) {
        unsubscribe();
        return;
      }
      scope.unsubscribe = unsubscribe;
      scope.observing = false;
      wake(scope);
    } finally {
      previous?.demand?.release();
    }
  }

  /** Call only with exact authority coverage or an authorised scope fence. */
  function retire(cuts: readonly Cut[]): void {
    const retired = cuts.filter((cut) => owed.delete(cut));
    if (retired.length === 0) return;
    updateScope();
    for (const cut of retired) options.retireCut(cut);
    notify("coverage");
  }

  function notify(producer: BodyProgressProducer): void {
    if (current === null) return;
    current.wakes.add(producer);
    wake(current);
  }

  return {
    add(cut: Cut): void {
      if (owed.has(cut)) return;
      owed.add(cut);
      updateScope();
      notify("capture");
    },
    setTakeoverPending(pending: boolean): void {
      if (takeoverPending === pending) return;
      takeoverPending = pending;
      updateScope();
      if (pending) notify("capture");
    },
    repoint(next: Destination | null): void {
      destination = next;
      updateScope();
    },
    cuts: (): readonly Cut[] => Array.from(owed),
    notify,
    retire,
    progressForTests: () =>
      current === null
        ? null
        : {
            hasDemand: current.demand !== null,
            placing: current.attempt !== null,
            awaiting: current.awaiting,
            observing: current.unsubscribe !== null,
          },
  };
}
