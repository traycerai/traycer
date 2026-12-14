import type { DialPriority } from "./dial-priority";

/**
 * A process-wide bound on how many host WebSockets may be CONNECTING at once,
 * with the Epic's own lanes let through ahead of boot prefetch.
 *
 * ## Why this exists
 *
 * Chromium's network service keeps ONE WebSocket throttler per RENDERER
 * PROCESS (`services/network/websocket_throttler.cc`) and delays every new
 * connection by
 *
 *     rand(1000..5000) ms * 2^min(pending + failed/(succeeded + 1), 16) / 65536
 *
 * where `pending` counts handshakes that have not completed. Under ~8 pending
 * that is tens of milliseconds; at 14-16 it is the full 1-5 seconds, PER new
 * socket. This app dials one socket per unary call and one per subscription,
 * so renderer boot hands the throttler ~50 simultaneous handshakes - and the
 * active Epic's lanes, created 45 ms after the shell mounted, completed 4.3
 * SECONDS later. Measured: list at 5823 ms, and 2051 ms with a gate of 6.
 *
 * The gate does not make connections cheaper. It stops the client asking for
 * more of them at once than the platform will serve promptly.
 *
 * ## Queue order and reserved capacity
 *
 * A FIFO gate still leaves the lanes behind the boot flood (measured: 720 ms
 * after session-ready). A fresh opening precedes the ordinary lanes.
 * `interactive` drains fully before `background`, so a
 * lane dialed after twenty catalog prefetches takes the next free slot rather
 * than the twenty-first. `dial-priority.ts` owns which method is which.
 *
 * Ordering alone was still not enough, and the re-measure said why: it decides
 * ADMISSION, and a slot already granted is held for its whole handshake. Both
 * Epic lanes arrived to find all six slots held by prefetch and waited for the
 * next release (551-655 ms of the rows' wait after session-ready). So
 * background may hold at most {@link MAX_BACKGROUND_CONNECTING} of the slots -
 * capacity an interactive dial can count on finding free, rather than a place
 * in a queue it still has to wait out.
 *
 * ## What holds a slot, and what gives it back
 *
 * A slot is taken when the native socket is CONSTRUCTED and given back on the
 * first of `open` / `error` / `close` - the three events that mean the
 * handshake is no longer pending, which is exactly what the throttler counts.
 *
 * A socket the caller closes BEFORE its dial started is dequeued instead:
 * Chromium never sees it. That matters beyond saving a connection, because
 * "destroying a PendingConnection whose OnCompleteHandshake has not been
 * called represents a handshake failure" - every socket torn down mid-dial
 * raises the `failed` term above and slows down everyone else's dial. The
 * caller is still owed the `close` it asked for; the factories deliver it on a
 * microtask.
 *
 * A caller abandoning a started handshake closes the native socket first
 * and returns the slot immediately. A late close event is idempotent.
 *
 * One consequence to know before it is read as host evidence: because a native
 * constructor that throws is reported as `error` then `close` (the factories
 * have no caller frame left to throw into once construction is deferred),
 * `openSession` sees `erroredBeforeOpen` and classifies a MALFORMED URL as a
 * dial `refusal`, where before the gate `create()` threw out of the request and
 * reported no dial outcome at all. It is unreachable in practice - dial URLs
 * are built from host addresses, not user input - and reporting a bare close
 * instead would classify identically, so it stands as written.
 *
 * ## When the dial timer starts
 *
 * At the grant, through {@link DialTicket.granted}. Time in the queue belongs
 * to this client, so counting it would report a host timeout the host never
 * caused. The queue has no clock of its own: a queued dial waits for a slot to
 * come back, by the rules above, or for its caller to give up, and a
 * `background` dial also waits out every `interactive` one.
 *
 * ## Runtime neutrality
 *
 * `@traycer-clients/shared` transport code is the CLI's too. Bun has no
 * throttle, so the gate buys nothing there - but it costs nothing either
 * (`queueMicrotask` is standard, the cap simply bounds concurrency), and a
 * second code path that only the renderer takes would be the more expensive
 * thing to own.
 */

/**
 * The cap. The throttler's knee is ~10 pending across the WHOLE renderer, and
 * this gate does not see every socket the renderer opens (Vite's HMR channel
 * in dev, DevTools), so it sits well under that rather than at it. Measured at
 * 6: ~70 ms per completed handshake with six in flight, i.e. the flood of ~50
 * drains in ~600 ms, against a 10 s dial timeout.
 *
 * It does see every HOST socket, including the relay leg - `RelaySocket` dials
 * through the same stream factory. The one way that could stop being true is a
 * Web Worker: a worker gets its own module instance and therefore its own
 * gate, while Chromium keeps counting both against one process. Today that
 * cannot happen by accident - the Epic worker proxies its stream frames
 * through the main thread, and `single-flight-imports-lint.test.ts` ("the
 * worker never dials") fails the build if anything under the worker directory
 * imports a socket factory. A worker that genuinely needed to dial would have
 * to be routed back through this thread, not given a second gate.
 */
const MAX_CONNECTING = 6;

/**
 * How many of those slots `background` may hold at once.
 *
 * Draining foreground first decides ADMISSION ORDER, and that turned out not
 * to be enough. A slot, once granted, is held for the whole handshake - so at
 * both Epic lane arrivals in the measured boot flood all six slots were already
 * held by `agent.gui.listModels` handshakes, and each lane waited for the next
 * RELEASE rather than jumping a queue. Under host load those handshakes ran
 * 100-245 ms (against ~70 ms idle), which is most of the 551-655 ms the rows
 * spent waiting after session-ready.
 *
 * Only the socket's owner can abandon a handshake. The gate leaves
 * `MAX_CONNECTING - MAX_BACKGROUND_CONNECTING` opportunities free of prefetch.
 *
 * A selected task's control request can claim one of these opportunities
 * while its grant is prepared. Status, state and chat compete for the rest.
 * With no competing traffic or reservations, interactive may use all six.
 */
const MAX_BACKGROUND_CONNECTING = 3;

const FOREGROUND = ["opening", "interactive"] as const;
const DRAIN_ORDER: readonly DialPriority[] = [...FOREGROUND, "background"];

export interface DialTicket {
  /** Reclassify a waiting dial. A granted slot keeps its accounting. */
  setPriority(priority: DialPriority): void;
  /** Settles when this dial is granted its slot; never if it is cancelled first. */
  readonly granted: Promise<void>;
  /**
   * Gives up a dial that has not started yet. `true` when this call dequeued
   * it - the caller now owes its own close notification, because no native
   * socket exists to deliver one. `false` when the dial has already started
   * (or was already cancelled), in which case the native socket is the
   * authority and `release` is what this ticket still owes.
   */
  cancel(): boolean;
  /** The handshake is no longer pending. Idempotent. */
  release(): void;
}

export interface DialGateStats {
  readonly connecting: number;
  /**
   * Opening and ordinary foreground handshakes count as interactive.
   * A full background share with waiting dials shows the reserve at work.
   * If interactive stays at zero throughout boot, check the method table.
   */
  readonly connectingInteractive: number;
  readonly connectingBackground: number;
  readonly queued: number;
}

export interface DialGate {
  /** Keep a foreground opportunity for control during credential preparation. */
  reserveOpening(): () => void;
  /**
   * Registers a dial without starting it inside acquire. A later release
   * can immediately start a queued interactive dial. Background dials
   * wait for the scheduled microtask so a retiring batch can withdraw.
   */
  acquire(priority: DialPriority, start: () => void): DialTicket;
  stats(): DialGateStats;
}

// The gate has no resource identity. A renderer can measure contention
// during a foreground operation, never infer which resource a dial serves.
type DialObserver = (
  priority: DialPriority,
) => ((granted: DialPriority) => void) | undefined;
let observer: DialObserver | undefined;

export function observeHostDials(next: DialObserver): () => void {
  observer = next;
  return () => {
    if (observer === next) observer = undefined;
  };
}

interface QueueEntry {
  priority: DialPriority;
  readonly start: () => void;
  started: boolean;
  cancelled: boolean;
  released: boolean;
}

/**
 * Builds an independent gate. Production shares exactly one
 * ({@link hostDialGate}) because the resource being rationed - concurrent
 * handshakes in this renderer process - is itself process-wide; this factory
 * exists so tests can exercise the queueing rules without module state
 * leaking between cases.
 */
export function createDialGate(): DialGate {
  const queues: Record<DialPriority, QueueEntry[]> = {
    opening: [],
    interactive: [],
    background: [],
  };
  /**
   * The one place a slot is counted. The TOTAL is derived from these rather
   * than tracked beside them: two counters that must agree is a state the
   * release paths (normal, cancelled-mid-pump, `start` threw) could drift
   * apart, and the cap is not worth that risk.
   */
  const connectingByPriority: Record<DialPriority, number> = {
    opening: 0,
    interactive: 0,
    background: 0,
  };
  const totalConnecting = (): number =>
    connectingByPriority.opening +
    connectingByPriority.interactive +
    connectingByPriority.background;
  let preparingOpenings = 0;
  // A synchronous failure during start frees its slot inside the loop.
  // The loop sees it directly, so it need not schedule a second pump.
  let pumping = false;

  /**
   * Only an actual opening can take a reserved opportunity. Asked BEFORE
   * the queue is drained, so a background entry that
   * cannot be admitted stays queued in order rather than being shifted off and
   * pushed back.
   */
  function canAdmit(priority: DialPriority): boolean {
    if (priority === "opening") return true;
    const reserved = Math.min(
      preparingOpenings,
      MAX_CONNECTING - MAX_BACKGROUND_CONNECTING,
    );
    if (totalConnecting() >= MAX_CONNECTING - reserved) return false;
    if (priority === "interactive") return true;
    return connectingByPriority.background < MAX_BACKGROUND_CONNECTING;
  }

  function takeNext(priorities: readonly DialPriority[]): QueueEntry | null {
    for (const priority of priorities) {
      if (!canAdmit(priority)) continue;
      const queue = queues[priority];
      while (queue.length > 0) {
        const entry = queue.shift();
        if (entry === undefined) break;
        if (entry.cancelled) continue;
        return entry;
      }
    }
    return null;
  }

  function pump(priorities: readonly DialPriority[]): void {
    if (pumping) return;
    pumping = true;
    try {
      while (totalConnecting() < MAX_CONNECTING) {
        // `null` here means "nothing admissible", which is not the same as
        // "nothing queued": background at its reserve with free total capacity
        // stops the loop and waits for a RELEASE to re-enter it. Every release
        // pumps, so there is no path that leaves an admissible entry parked.
        const entry = takeNext(priorities);
        if (entry === null) return;
        entry.started = true;
        connectingByPriority[entry.priority] += 1;
        try {
          entry.start();
        } catch (cause) {
          // A `start` that threw never installed the listeners that release
          // this slot. Account for it here or the gate shrinks by one for the
          // life of the process - and after six, all host traffic stops. Both
          // factories translate a construction failure into `error` + `close`
          // themselves, so this is a backstop, not a live path.
          entry.released = true;
          connectingByPriority[entry.priority] -= 1;
          throw cause;
        }
      }
    } finally {
      pumping = false;
    }
  }

  return {
    reserveOpening() {
      preparingOpenings++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        preparingOpenings--;
        queueMicrotask(() => pump(DRAIN_ORDER));
      };
    },
    acquire(priority: DialPriority, start: () => void): DialTicket {
      let markGranted = (): void => undefined;
      const granted = new Promise<void>((resolve) => {
        markGranted = resolve;
      });
      let grantedProbe = observer?.(priority);
      const entry: QueueEntry = {
        priority,
        start: () => {
          grantedProbe?.(entry.priority);
          markGranted();
          start();
        },
        started: false,
        cancelled: false,
        released: false,
      };
      queues[priority].push(entry);
      // Deferred so `start` can never run inside the caller's constructor,
      // before the caller has finished wiring up the ticket it is about to
      // release.
      queueMicrotask(() => pump(DRAIN_ORDER));
      return {
        granted,
        setPriority(next): void {
          if (entry.started || entry.cancelled || entry.priority === next)
            return;
          const previous = queues[entry.priority];
          const index = previous.indexOf(entry);
          if (index < 0) return;
          previous.splice(index, 1);
          if (entry.priority === "background") grantedProbe = observer?.(next);
          entry.priority = next;
          queues[next].push(entry);
          queueMicrotask(() => pump(DRAIN_ORDER));
        },
        cancel(): boolean {
          if (entry.started || entry.cancelled) return false;
          // Left in place for `takeNext` to skip. Splicing it out would be an
          // O(n) scan on every cancel, and the flood this gate exists for is
          // exactly when cancels come in bulk.
          entry.cancelled = true;
          return true;
        },
        release(): void {
          if (!entry.started || entry.released) return;
          entry.released = true;
          connectingByPriority[entry.priority] -= 1;
          // Preserve immediate handoff to a waiting user. A feed's teardown
          // must be able to withdraw the rest of its batch in this turn.
          if (!pumping) {
            if (queues.opening.length || queues.interactive.length)
              pump(FOREGROUND);
            if (queues.background.length)
              queueMicrotask(() => pump(DRAIN_ORDER));
          }
        },
      };
    },

    stats(): DialGateStats {
      // Counts what is still WAITING, so a cancelled entry that no pump has
      // swept past yet does not read as a pending dial. Diagnostic only - a
      // linear scan is fine here and nothing on the dial path calls it.
      const waiting = (queue: readonly QueueEntry[]): number =>
        queue.filter((entry) => !entry.cancelled).length;
      return {
        connecting: totalConnecting(),
        connectingInteractive:
          connectingByPriority.interactive + connectingByPriority.opening,
        connectingBackground: connectingByPriority.background,
        queued:
          waiting(queues.opening) +
          waiting(queues.interactive) +
          waiting(queues.background),
      };
    },
  };
}

/**
 * The gate every host socket in this process passes through. Shared by the
 * unary and stream factories because they contend for the same platform
 * resource; a per-factory gate would let each open six.
 */
export const hostDialGate: DialGate = createDialGate();
