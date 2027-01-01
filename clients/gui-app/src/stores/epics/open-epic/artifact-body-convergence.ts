import type { OwedBodyWork } from "./runtime/worker/owed-body-work";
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
  | { readonly kind: "wait"; readonly for: BodyProgressProducer | "authority" }
  | { readonly kind: "blocked" }
  | { readonly kind: "unplaced" }
  /**
   * The body holds content this app version cannot read (`content` names it),
   * so no attempt on this body can place or prove anything. The owed work
   * stays owed and its source stays retained, and the owner reports the body
   * as unreadable, never as saving.
   *
   * A capture, an admission or coverage does not read the body again. A new
   * seed or any later host frame for the body (`"proof"`), a change of demand
   * or a repoint does. The verdict ends when an attempt gets past the read,
   * or when no work is left. A verdict found in the seed can end with a later
   * seed. One found in the outgoing body, the archive or the captured edit
   * sources does not change with a seed, so it lasts while that work is held.
   */
  | { readonly kind: "unreadable"; readonly content: string };

export interface BodyProgressHeldContext {
  readonly work: OwedBodyWork;
  getHeldBody(): HeldArtifactBody | null;
  adoptHeldBody(
    held: HeldArtifactBody,
    publish: () => void,
    accept: (() => boolean) | undefined,
  ): boolean;
  readCarrySources(): readonly OpenEpicStoreHandle[];
  retireCoveredSource(source: OpenEpicStoreHandle): void;
}

export interface BodyProgressDestination<Cut, Proof, Origin = never> {
  subscribe(wake: (producer: BodyProgressProducer) => void): () => void;
  /** Values retain identity for the same demand incarnation and exact proof. */
  read(): { readonly demand: object | null; readonly proof: Proof | null };
  /**
   * What this app cannot read in the seed the destination was last offered,
   * when that refusal is why it has no proof; null otherwise.
   */
  readUnreadable(): string | null;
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
  readonly wakes: Set<BodyProgressProducer | "new-cut">;
  unsubscribe: (() => void) | null;
  demand: { readonly identity: object; readonly release: () => void } | null;
  proof: Proof | null;
  proofEpoch: number;
  attempt: AbortController | null;
  awaiting:
    | BodyProgressProducer
    | "authority"
    | "blocked"
    | "unplaced"
    | "unreadable"
    | null;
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
  /** Takes the cuts out unsettled: their owner keeps them, this body does not. */
  withdraw(cuts: readonly Cut[]): void;
  progressForTests(): BodyProgressStatus | null;
}

export interface BodyProgressStatus {
  readonly hasDemand: boolean;
  readonly placing: boolean;
  readonly awaiting:
    | BodyProgressProducer
    | "authority"
    | "blocked"
    | "unplaced"
    | "unreadable"
    | null;
  readonly observing: boolean;
  /** What the body holds that this app cannot read, while that holds. */
  readonly unreadable: string | null;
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
  /**
   * Called when the body becomes unreadable (`content` names what it holds)
   * and with null when it stops being so: a later attempt read it, the work
   * settled, or the scope ended.
   */
  readonly onUnreadableChanged?: (content: string | null) => void;
}): ArtifactBodyConvergence<Cut, Proof, Origin> {
  const owed = new Set<Cut>();
  let takeoverPending = false;
  let unreadable: string | null = null;

  function setUnreadable(content: string | null): void {
    if (unreadable === content) return;
    unreadable = content;
    options.onUnreadableChanged?.(content);
  }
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
    scope.awaiting = result.kind === "wait" ? result.for : result.kind;
    if (result.kind === "unreadable") setUnreadable(result.content);
    // A wait for proof or demand can be answered before the body is read,
    // so it says nothing about whether the body became readable; any other
    // answer got past the read.
    else if (
      result.kind !== "wait" ||
      (result.for !== "proof" && result.for !== "demand")
    )
      setUnreadable(null);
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
            retire(
              covered.filter(
                (cut) =>
                  stagedCuts.has(cut) ||
                  (owed.has(cut) && options.getOrigin?.(cut) !== undefined),
              ),
            );
          }
        },
        (cut) => (owed.has(cut) ? options.getOrigin?.(cut) : undefined),
      );
    } catch (cause: unknown) {
      if (current !== scope || scope.attempt !== attempt) return;
      options.reportFailure(cause);
      // A later host frame can repair the facts used by this attempt even
      // when its target object has not changed. Preserve custody until then.
      result = { kind: "wait", for: "proof" };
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

  /**
   * Waits for a proof. No proof can follow a seed this app cannot read until
   * another seed arrives, so that wait is named for what it is.
   */
  function awaitProof(scope: Scope): void {
    const refused = scope.destination.readUnreadable();
    scope.awaiting = refused === null ? "proof" : "unreadable";
    if (refused !== null) setUnreadable(refused);
    scope.wakes.clear();
  }

  /** Whether the settled attempt has no wake that would place again. */
  function staysSettled(scope: Scope): boolean {
    const { awaiting } = scope;
    if (awaiting === "blocked") return true;
    if (awaiting === null || scope.wakes.has("proof")) return false;
    if (awaiting === "unplaced") return !scope.wakes.has("new-cut");
    if (awaiting === "authority") return !scope.wakes.has("admission");
    // Of the named wakes, only "proof" reads an unreadable body again. A
    // demand change or a repoint resets `awaiting` before this check.
    return awaiting === "unreadable" || !scope.wakes.has(awaiting);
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
      awaitProof(scope);
      return;
    }
    if (staysSettled(scope)) return;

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
    if (!hasWork()) setUnreadable(null);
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

  function withdraw(cuts: readonly Cut[]): void {
    if (cuts.filter((cut) => owed.delete(cut)).length === 0) return;
    // An attempt under way has staged them already.
    if (current !== null) endAttempt(current);
    updateScope();
    notify("capture");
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
      current?.wakes.add("new-cut");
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
    withdraw,
    progressForTests: () =>
      current === null
        ? null
        : {
            hasDemand: current.demand !== null,
            placing: current.attempt !== null,
            awaiting: current.awaiting,
            observing: current.unsubscribe !== null,
            unreadable,
          },
  };
}
