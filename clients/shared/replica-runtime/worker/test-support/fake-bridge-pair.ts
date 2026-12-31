/**
 * Connect real endpoints without a Worker. structuredClone with the sender's
 * transfer list detaches sent buffers and throws on uncloneable payloads at
 * post time. The receiver sees a clone, so identity cannot mask a bad post.
 */
import type { BridgeTransport } from "../bridge-endpoint";

export interface RecordedPost {
  /**
   * The frame as delivered (the clone), which is what the receiving endpoint
   * actually saw. Asserting on the sender's object would read pre-transfer
   * state.
   */
  readonly delivered: unknown;
  /**
   * The buffers the sender handed over. Recorded before the clone, because a
   * transferred buffer is detached by the time the clone returns and its
   * `byteLength` reads 0 afterwards.
   */
  readonly transferredByteLengths: readonly number[];
  readonly transferCount: number;
}

export interface FakeBridgePair {
  readonly main: BridgeTransport;
  readonly worker: BridgeTransport;
  /** Both logs record posts in order. */
  readonly fromMain: readonly RecordedPost[];
  readonly fromWorker: readonly RecordedPost[];
  /**
   * Drain queued frames and the replies their handlers post asynchronously.
   * Queued delivery lets tests control interleaving with flush or deliverNext.
   * Synchronous delivery needs no flush.
   */
  flush(): Promise<void>;
  /**
   * Delivers the oldest queued frame alone, and lets what it causes reach the
   * queue, which stays queued. False when nothing was queued. It is how a test
   * acts between two frames of one burst.
   */
  deliverNext(): Promise<boolean>;
  /** Stops delivery in both directions, as a terminated worker would. */
  sever(): void;
  /**
   * Bootstrap spawnEpicRuntimeWorker synchronously or composition fails.
   * openStoreForTestWithQueuedBridge switches to queued delivery afterwards
   * so this transport need not recognise bootstrap frames. Tests should
   * switch modes themselves only to exercise a particular interleaving.
   */
  setDelivery(next: FakeBridgeDelivery): void;
  /**
   * Holds the next matching frame from main to worker and every main frame
   * after it, in order, as a slow worker would; the answer delivers them.
   */
  holdMainFramesFrom(matches: (message: unknown) => boolean): () => void;
}

export type FakeBridgeDelivery = "sync" | "queued";

/** Enough rounds for any legitimate call/reply chain; a bound, not a budget. */
const MAX_FLUSH_ROUNDS = 50;

export function createFakeBridgePair(
  delivery: FakeBridgeDelivery,
): FakeBridgePair {
  const fromMain: RecordedPost[] = [];
  const fromWorker: RecordedPost[] = [];
  const queue: Array<() => void> = [];
  let severed = false;
  // Mode changes leave frames already in the queue there.
  let deliveryMode: FakeBridgeDelivery = delivery;
  let fifoMainMatch: ((message: unknown) => boolean) | null = null;
  let fifoMainFrames: Array<() => void> | null = null;

  const mainListeners = new Set<(message: unknown) => void>();
  const workerListeners = new Set<(message: unknown) => void>();

  function makeSide(
    record: RecordedPost[],
    own: Set<(message: unknown) => void>,
    peers: Set<(message: unknown) => void>,
  ): BridgeTransport {
    return {
      post(message, transfer): void {
        if (severed) return;
        const transferredByteLengths = transfer.map(
          (buffer) => buffer.byteLength,
        );
        const delivered: unknown = structuredClone(message, {
          transfer: [...transfer],
        });
        record.push({
          delivered,
          transferredByteLengths,
          transferCount: transfer.length,
        });
        const deliver = (): void => {
          if (severed) return;
          // A copy of the listener set: a listener that unsubscribes during
          // dispatch (the endpoint's own dispose does exactly this) must not
          // mutate the collection being walked.
          for (const listener of [...peers]) listener(delivered);
        };
        if (record === fromMain && fifoMainFrames !== null) {
          fifoMainFrames.push(deliver);
          return;
        }
        if (record === fromMain && fifoMainMatch?.(delivered) === true) {
          fifoMainMatch = null;
          fifoMainFrames = [deliver];
          return;
        }
        if (deliveryMode === "sync") {
          deliver();
          return;
        }
        queue.push(deliver);
      },
      subscribe(listener): () => void {
        own.add(listener);
        return () => {
          own.delete(listener);
        };
      },
    };
  }

  const main = makeSide(fromMain, mainListeners, workerListeners);
  const worker = makeSide(fromWorker, workerListeners, mainListeners);

  return {
    main,
    worker,
    fromMain,
    fromWorker,
    async flush(): Promise<void> {
      // Wait a macrotask after each batch so even deeply nested promise
      // handlers can enqueue replies before the empty check. Counting
      // microtasks can miss a reply. Use real timers or flush may hang.
      for (let round = 0; round < MAX_FLUSH_ROUNDS; round += 1) {
        const batch = queue.splice(0, queue.length);
        for (const deliver of batch) deliver();
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
        if (queue.length === 0) return;
      }
      // Surface posting loops here before the test times out elsewhere.
      throw new Error(
        `fake bridge pair: still delivering after ${String(MAX_FLUSH_ROUNDS)} rounds`,
      );
    },
    async deliverNext(): Promise<boolean> {
      const deliver = queue.shift();
      if (deliver === undefined) return false;
      deliver();
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      return true;
    },
    setDelivery(next): void {
      deliveryMode = next;
    },
    holdMainFramesFrom(matches): () => void {
      if (fifoMainMatch !== null || fifoMainFrames !== null) {
        throw new Error("fake bridge pair already holds main frames");
      }
      fifoMainMatch = matches;
      return () => {
        fifoMainMatch = null;
        const frames = fifoMainFrames ?? [];
        fifoMainFrames = null;
        for (const deliver of frames) {
          if (deliveryMode === "sync") deliver();
          else queue.push(deliver);
        }
      };
    },
    sever(): void {
      severed = true;
      queue.length = 0;
    },
  };
}
