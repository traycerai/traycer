import { log } from "../app/logger";

/** How long a quit waits for the state flush before it goes ahead anyway. */
export const QUIT_STATE_FLUSH_TIMEOUT_MS = 5_000;

export interface QuitGateTimer {
  cancel(): void;
}

export interface QuitGateDeps {
  /** Flush the state this process holds for the next launch. Never rejects. */
  readonly flushState: () => Promise<void>;
  /** How long to wait for `flushState` before quitting without it. */
  readonly flushTimeoutMs: number;
  readonly schedule: (delayMs: number, callback: () => void) => QuitGateTimer;
  /** The flush was still running at the timeout: log what stays unsaved. */
  readonly onFlushTimeout: () => void;
  /** `app.quit()`. */
  readonly quit: () => void;
}

/**
 * The one way a quit is let through: every path, including a repeat
 * `before-quit` pass that the update sequence lets through, first awaits the
 * state flush, for at most `flushTimeoutMs`, so a hung disk never keeps the
 * app open. A pass that arrives while that wait runs is prevented, and the
 * quit fires once it has finished.
 */
export class QuitGate {
  private readonly deps: QuitGateDeps;
  private authorized = false;
  private releasing = false;

  constructor(deps: QuitGateDeps) {
    this.deps = deps;
  }

  /** The quit was let through: the pass that sees this proceeds. */
  isAuthorized(): boolean {
    return this.authorized;
  }

  /** Await `work` and the state flush (bounded), then let the quit through. */
  release(work: Promise<unknown>): void {
    if (this.authorized || this.releasing) return;
    this.releasing = true;
    void Promise.all([
      work.catch((error: unknown) => {
        log.warn("[desktop] quit work failed - quitting anyway", error);
      }),
      this.boundedFlush(),
    ]).then(() => {
      this.authorized = true;
      this.deps.quit();
    });
  }

  private boundedFlush(): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.deps.schedule(this.deps.flushTimeoutMs, () => {
        this.deps.onFlushTimeout();
        resolve();
      });
      const flushed = (): void => {
        timer.cancel();
        resolve();
      };
      this.deps.flushState().then(flushed, flushed);
    });
  }
}
