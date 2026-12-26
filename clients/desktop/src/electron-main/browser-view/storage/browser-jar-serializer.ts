import { registrableDomain } from "@traycer/protocol/host/browser/registrable-domain";

/**
 * The order in which this process is allowed to touch the `primary` jar
 * (universal-sign-in ticket 03).
 *
 * Everything that writes or empties the jar runs through here: the observed
 * sign-in merge, "clear cookies for this site", the host-driven evict, and
 * "forget all browser logins". Before it existed, the applier's "is a clear
 * running?" check was a read taken at one moment and acted on at a later one,
 * with an `await` in between - so a clear could begin, and finish, between the
 * check and the merge that trusted it. Serialising the two removes the interval
 * rather than narrowing it: the check and the write it authorises are now in the
 * same critical section, and the answer cannot change under them.
 *
 * The key is the registrable domain, so unrelated sites still proceed in
 * parallel - a merge for `example.com` must not wait behind a clear of
 * `other.test`, and only same-site work has an ordering to get wrong. "Forget
 * all" names no site, so it takes a barrier over every key instead.
 *
 * Ordering never waits on a duration: work is admitted when the work before it
 * has SETTLED, which is a fact rather than an estimate. The single timer below
 * is a liveness escape and decides no ordering - see
 * {@link BARRIER_ACTION_TIMEOUT_MS}. Bounding the QUEUE is the caller's job -
 * the applier admits a frame through its per-connection budget before it
 * queues.
 */
/**
 * How long a whole-jar barrier may hold the gate closed before it is forced
 * open (browser-security-hardening H11).
 *
 * NOT an ordering decision, and not an estimate of how long a forget takes:
 * ordering here rests on a fact - the gate opens when the barrier's own work
 * settles, and every path through `runOnEveryDomain` opens it on settlement,
 * success or failure, expired or not (an expired barrier keeps the gate for
 * its action's in-flight call to land, up to `BARRIER_SETTLE_GRACE_MS`, since
 * an abort cancels no Electron call already made). That fact covers
 * everything except the one
 * case no fact can: a Chromium call that never settles at all (a wedged CDP
 * attach inside "forget all browser logins"). A promise that never resolves
 * emits no event to order against, so the only way to bound it is elapsed
 * time. Without this, one wedged call froze every cookie operation in the
 * process for its whole lifetime.
 *
 * Chosen an order of magnitude above any real forget (which clears partitions
 * locally, in well under a second) so it can only ever fire on a wedge, never
 * on a slow machine.
 *
 * Two things it is NOT. It is not a per-action budget: the bound is armed
 * before the wait for the work ahead, so a barrier queued behind another
 * shares the elapsed time with it and a chain of them is bounded in total
 * rather than each getting a fresh 30s to act in - and a barrier whose time
 * runs out while it is still waiting GIVES UP (its caller learns so, its
 * action never runs) rather than running late under no barrier; a forget-all
 * confirmed while a login import reads a large jar or sits on a minutes-long
 * keystore prompt (both inside the import's barrier, from its confirmation
 * on) fails and is retried after, it does not empty the jar behind the
 * user's back. And it is not what orders a
 * forget against a host's observations - that is the forget ledger's revision
 * and its ack (`browser-forget-ledger.ts`), which decide on facts and would
 * still hold if this bound fired mid-forget. This only stops a wedged call
 * from freezing every cookie operation in the process for its lifetime.
 */
/**
 * The whole-jar barrier's budget for forget-all: a clear that has not settled
 * in this long is wedged, and the per-domain work queued behind it is let
 * through. A caller with a longer bounded action (the login import, which
 * writes every chosen site) passes its own budget and reads the abort signal.
 */
export const BARRIER_ACTION_TIMEOUT_MS = 30_000;

/**
 * How long an expired barrier's gate stays closed for its action to settle.
 * A cooperative action (the login import) reads the aborted signal between
 * Electron calls and settles as soon as the call in flight lands - well under
 * this. A call that has not landed in this long is the wedge the timer is
 * for, and the gate is forced open rather than frozen behind it.
 */
export const BARRIER_SETTLE_GRACE_MS = BARRIER_ACTION_TIMEOUT_MS;

/** How long a whole-jar read waits for the single-site work ahead of it. */
const SITE_WORK_WAIT_MS = 10_000;

export class BrowserJarSerializer {
  /**
   * Tail of the work chain per domain key. An entry is deleted once it is both
   * settled and still the tail, so the map holds only the sites in flight.
   */
  private readonly domainChains = new Map<string, Promise<void>>();
  /** Every domain chain currently in flight, for a barrier to wait behind. */
  private readonly inFlight = new Set<Promise<void>>();
  /**
   * Resolves when no barrier is pending or running. Domain work captures it
   * before queueing, which is what stops work admitted after a barrier was
   * requested from slipping in front of it.
   */
  private barrierGate: Promise<void> = Promise.resolve();

  /**
   * Runs a whole-jar READ with no barrier running under it, and after the
   * per-site work requested before it - for a read that
   * must not see a jar mid-barrier, which is the one thing a barrier's action
   * cannot promise its per-site steps add up to at every instant: a
   * whole-jar capture taken while the login import is writing site by site
   * would carry some sites imported and some not, and a host that took it
   * would hold that hybrid until the next capture.
   *
   * Shaped like {@link runOnDomain}, and the shape is the guarantee: the
   * gate is captured and the read registered in `inFlight` SYNCHRONOUSLY,
   * so a barrier requested after this call waits behind the read (it is in
   * that barrier's `ahead`), and a barrier requested before it is the gate
   * this read waits on. Merely waiting for the gate and then reading - the
   * earlier shape - left the read outside every barrier's accounting, and a
   * barrier published between the wait and the read wrote under it.
   *
   * `waitMs` bounds only the WAIT for the gate, for a caller with a budget
   * of its own (the final capture at quit): a gate still closed when it runs
   * out answers `barrier-held` and reads nothing, rather than shipping the
   * hybrid it exists to prevent. `null` waits however long the barrier
   * holds. Never called by a barrier's or a site's own action - that would
   * wait on itself.
   *
   * The per-site work: a home offers its sign-ins and then asks for the jar.
   * Read before those cookies are written, the jar says they are gone, and
   * the home drops them. The wait for it is bounded, and under a `waitMs` at
   * most half of what the gate left: a write that never ends must not cost the
   * read, nor a quit its capture.
   */
  readBehindBarrier<T>(
    read: () => Promise<T>,
    waitMs: number | null,
  ): Promise<JarReadOutcome<T>> {
    const gate = this.barrierGate;
    const startedAt = Date.now();
    const siteWork = Promise.all(this.domainChains.values()).then(ignore);
    const run = (async (): Promise<JarReadOutcome<T>> => {
      if (waitMs === null) {
        await gate;
      } else if (!(await settlesWithin(gate, waitMs))) {
        return { ok: false, reason: "barrier-held" };
      }
      const left =
        waitMs === null ? Infinity : waitMs - (Date.now() - startedAt);
      await settlesWithin(siteWork, Math.min(SITE_WORK_WAIT_MS, left / 2));
      return { ok: true, value: await read() };
    })();
    const settled = run.then(ignore, ignore);
    this.inFlight.add(settled);
    void settled.then(() => {
      this.inFlight.delete(settled);
    });
    return run;
  }

  /** Runs `action` with no other jar work for the same registrable domain. */
  runOnDomain<T>(domain: string, action: () => Promise<T>): Promise<T> {
    const key = registrableDomain(domain) ?? domain;
    const previous = this.domainChains.get(key);
    const gate = this.barrierGate;
    const run = (async (): Promise<T> => {
      await gate;
      if (previous !== undefined) await previous;
      return await action();
    })();
    const settled = run.then(ignore, ignore);
    this.domainChains.set(key, settled);
    this.inFlight.add(settled);
    void settled.then(() => {
      this.inFlight.delete(settled);
      if (this.domainChains.get(key) === settled) this.domainChains.delete(key);
    });
    return run;
  }

  /**
   * Runs `action` with no other jar work at all - "forget all browser logins",
   * which empties every site at once and therefore has no key to queue behind.
   *
   * The gate is published SYNCHRONOUSLY, before the first await, so a
   * `runOnDomain` call made while the barrier is still waiting for the work
   * ahead of it queues behind the barrier rather than racing it. It is
   * CHAINED behind the barrier ahead's gate: whatever this barrier's timer
   * does, its gate cannot open while the one before it still holds the jar.
   *
   * A barrier whose time runs out while it is still WAITING gives up: the
   * caller is answered with the expiry, and the action never starts. The one
   * outcome worse than a forget-all that failed is one that reported failure
   * and then emptied the jar minutes later, under no barrier at all. A
   * barrier whose time runs out while its action is RUNNING aborts the
   * signal; the action reads it between its steps, stops, and the caller is
   * answered with what the action then settles with - within the grace.
   * A login import the timer catches mid-site puts its reached cookies
   * back, pushes what it did commit and answers `incomplete`, and that
   * answer is the caller's, not a rejection that reads as "nothing was
   * imported". Only an action that has not settled by the end of the grace
   * - the wedge - is answered with the expiry, as the gate is forced open.
   */
  runOnEveryDomain<T>(
    action: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    const previousBarrier = this.barrierGate;
    const ahead = [...this.inFlight];
    let openGate = (): void => undefined;
    const ownGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    this.barrierGate = previousBarrier.then(() => ownGate);
    // Aborted the moment the barrier expires, BEFORE the gate opens: an
    // action that is still running when its time is up (a long login import)
    // must stop mutating the jar, since the work queued behind it is about to
    // be admitted. The action reads the signal between its steps; the race
    // below only stops the caller waiting, never the action itself.
    const controller = new AbortController();
    return (async (): Promise<T> => {
      // Armed before the first await so it covers the whole barrier: the wait
      // for the work ahead can wedge on the same kind of hung call the action
      // can.
      let expire = (): void => undefined;
      const expired = new Promise<never>((_resolve, reject) => {
        expire = (): void => reject(barrierExpiredError(timeoutMs));
      });
      let running = false;
      let gaveUp = false;
      const run = (async (): Promise<T> => {
        await previousBarrier;
        await Promise.all(ahead);
        // Expired during the wait: the caller has its answer and the gate is
        // given up, so nothing may start now - least of all a forget-all the
        // user was just told did not happen.
        if (controller.signal.aborted) throw barrierExpiredError(timeoutMs);
        running = true;
        return await action(controller.signal);
      })();
      // The race answers the caller once. A `run` that settles after that -
      // the cancel above, or an action rejecting past its expiry - has nobody
      // left to answer, and must not surface as an unhandled rejection.
      const settled = run.then(ignore, ignore);
      const timer = setTimeout(() => {
        gaveUp = true;
        // The signal first: the action must learn to stop before anything
        // queued behind it can be admitted.
        controller.abort();
        if (!running) {
          // Still waiting: nothing of this barrier's is touching the jar, and
          // the gate is chained behind the barrier ahead anyway. The caller
          // is answered now - its action never ran, so there is no other
          // answer to wait for.
          expire();
          openGate();
          return;
        }
        // Mid-action: an Electron call already in flight is not cancelled by
        // the abort, and admitting a forget-all under it would let that call
        // land in the emptied jar afterwards. The action reads the signal
        // between its calls, so one that is merely long settles as soon as
        // the call in flight does - and the caller is answered with THAT,
        // the gate opening then: the import's `incomplete`, with what it
        // committed pushed, is an answer the expiry must not pre-empt. Only
        // an action that never settles - a wedged call, the case the timer
        // exists for - is answered with the expiry, as the gate is forced
        // open after the grace.
        const grace = setTimeout(() => {
          expire();
          openGate();
        }, BARRIER_SETTLE_GRACE_MS);
        grace.unref();
        void settled.then(() => {
          clearTimeout(grace);
          openGate();
        });
      }, timeoutMs);
      timer.unref();
      try {
        return await Promise.race([run, expired]);
      } finally {
        // Clearing before `openGate` is what keeps `expired` from rejecting
        // after the race has already settled. After an expiry the gate is
        // the timer's to open, on the terms above.
        clearTimeout(timer);
        if (!gaveUp) openGate();
      }
    })();
  }
}

/** What a {@link BrowserJarSerializer.readBehindBarrier} answers. */
export type JarReadOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: "barrier-held" };

/** `true` once `gate` resolves, `false` if `waitMs` elapses first. */
function settlesWithin(gate: Promise<void>, waitMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      resolve(false);
    }, waitMs);
    timer.unref();
    void gate.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

function barrierExpiredError(timeoutMs: number): Error {
  return new Error(
    `The whole-jar barrier did not settle within ${timeoutMs}ms; the jar gate was forced open.`,
  );
}

function ignore(): void {
  return undefined;
}
