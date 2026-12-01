import type { DraftImagePollAnswer } from "./draft-image-store";
import type {
  DraftImagePrepare,
  DraftImagePrepareReply,
} from "../../ipc-contracts/draft-image-types";

export interface DraftImagePollWindow {
  readonly windowId: string;
  /** Delivers `prepare` to the window's current document; `false` if it could not. */
  send(prepare: DraftImagePrepare): boolean;
}

export interface DraftImageRootPollPorts {
  /** Every live app window (the window registry). */
  windows(): readonly DraftImagePollWindow[];
  /** How long a window has to answer before the pass is abandoned. */
  readonly timeoutMs: number;
  readonly schedule: (
    delayMs: number,
    callback: () => void,
  ) => { cancel(): void };
}

interface OpenPoll {
  readonly id: number;
  readonly waiting: Set<string>;
  readonly rooted: Set<string>;
  readonly finish: (rooted: ReadonlySet<string> | null) => void;
}

/**
 * Asks every live window, once per collection, which candidates it roots.
 *
 * A window answers in the same tick it stops reporting the candidates as
 * present, so after its answer nothing in it can name a candidate without
 * stripping it, putting it or reading it. The pass is abandoned (`null`) when
 * there is no window, a window answers "unknown", a window does not answer in
 * time, the set of windows changes, or a window's document is replaced or
 * lost before the decision.
 */
export class DraftImageRootPolls {
  private readonly ports: DraftImageRootPollPorts;
  private nextId = 1;
  /** Bumped by every change to the windows or their documents. */
  private generation = 0;
  private current: OpenPoll | null = null;

  constructor(ports: DraftImageRootPollPorts) {
    this.ports = ports;
  }

  /**
   * Sends `prepare` to every live window. `id` names the pass in the
   * `settled` broadcast that ends it; `result` is `null` when it was abandoned.
   */
  open(candidates: ReadonlySet<string>): {
    readonly id: number;
    readonly result: Promise<DraftImagePollAnswer | null>;
  } {
    // One pass at a time: the store refuses a second collection first.
    this.abandon();
    const id = this.nextId;
    this.nextId += 1;
    const windows = this.ports.windows();
    if (windows.length === 0) return { id, result: Promise.resolve(null) };
    const generation = this.generation;
    const stillCurrent = (): boolean => this.generation === generation;
    const result = new Promise<DraftImagePollAnswer | null>((resolve) => {
      const timer = this.ports.schedule(this.ports.timeoutMs, () => {
        this.abandon();
      });
      const poll: OpenPoll = {
        id,
        waiting: new Set(windows.map((window) => window.windowId)),
        rooted: new Set(),
        finish: (rooted) => {
          timer.cancel();
          if (this.current === poll) this.current = null;
          resolve(rooted === null ? null : { rooted, current: stillCurrent });
        },
      };
      this.current = poll;
      const prepare: DraftImagePrepare = { id, candidates: [...candidates] };
      for (const window of windows) {
        if (this.current !== poll) return;
        if (!window.send(prepare)) {
          this.abandon();
          return;
        }
      }
    });
    return { id, result };
  }

  /** A window's answer, from its current main frame. */
  answer(windowId: string, reply: DraftImagePrepareReply): void {
    const poll = this.current;
    if (poll === null || reply.id !== poll.id) return;
    if (!poll.waiting.has(windowId)) return;
    if (reply.rooted === null) {
      this.abandon();
      return;
    }
    for (const hash of reply.rooted) poll.rooted.add(hash);
    poll.waiting.delete(windowId);
    if (poll.waiting.size === 0) poll.finish(poll.rooted);
  }

  /**
   * The set of windows changed, or a window's document started navigating,
   * crashed or was destroyed.
   */
  windowsChanged(): void {
    this.generation += 1;
    this.abandon();
  }

  private abandon(): void {
    this.current?.finish(null);
  }
}
