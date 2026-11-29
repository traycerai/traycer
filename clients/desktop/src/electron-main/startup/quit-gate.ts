import { log } from "../app/logger";

export interface QuitGateDeps {
  /** Flush the state this process holds for the next launch. Never rejects. */
  readonly flushState: () => Promise<void>;
  /** `app.quit()`. */
  readonly quit: () => void;
}

/**
 * The one way a quit is let through: every path, including a repeat
 * `before-quit` pass that the update sequence lets through, first awaits the
 * state flush. A pass that arrives while that flush runs is prevented, and the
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

  /** Await `work` and the state flush, then let the quit through. */
  release(work: Promise<unknown>): void {
    if (this.authorized || this.releasing) return;
    this.releasing = true;
    void Promise.all([
      work.catch((error: unknown) => {
        log.warn("[desktop] quit work failed - quitting anyway", error);
      }),
      this.deps.flushState(),
    ]).then(() => {
      this.authorized = true;
      this.deps.quit();
    });
  }
}
