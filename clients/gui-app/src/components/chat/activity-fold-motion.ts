// Share the time rule, never the elapsed budget, between fold phases.
// One 30 Hz interval preserves the existing curve at ordinary refresh rates.
// A blocked frame costs time without leaving distance to catch up later.
export class FoldClock {
  private previous: number | undefined;
  elapsed = 0;

  suspend() {
    this.previous = undefined;
  }

  tick(now: number | undefined, eligible: boolean) {
    // A React commit can pay for an arrival synchronously between paints.
    if (now === undefined) return this.elapsed;
    if (this.previous !== undefined) {
      if (now <= this.previous) return this.elapsed;
      if (eligible) this.elapsed += Math.min(33.4, now - this.previous);
    } else if (!eligible) return this.elapsed;
    this.previous = now;
    return this.elapsed;
  }
}

export interface WindowClose {
  readonly controller: AbortController;
  readonly steer: HTMLElement;
  readonly canWait: (row: string, steer: string) => boolean;
  done?: Promise<void>;
}

// The list can place the next message one layout behind its shrinking row.
// Only the original adjacent pair can owe a move. Fractional rounding, a
// recycled container or a detached reader must never hold the grid open.
function awaitingPlacement(grid: HTMLElement, close: WindowClose) {
  const { steer } = close;
  const row = grid.closest<HTMLElement>("[data-row-key]");
  const { rowKey: steerKey, steeredAfter } = steer.dataset;
  if (!row?.dataset.rowKey || !steerKey || !steeredAfter) return false;
  return (
    steer.isConnected &&
    steeredAfter === row.dataset.messageId &&
    close.canWait(row.dataset.rowKey, steerKey) &&
    steer.getBoundingClientRect().top - row.getBoundingClientRect().bottom > 1
  );
}

// Keep CSS responsible for the grid interpolation, easing and reduced motion.
// Only the original steered exit is sampled. Ordinary windows run unaided.
export function driveWindowClose(
  grid: HTMLElement | null,
  close: WindowClose,
  finish: () => void,
) {
  const { signal } = close.controller;
  const exit =
    grid?.dataset.shown === "false" && typeof grid.getAnimations === "function"
      ? grid
          .getAnimations()
          .find(
            (animation) =>
              "transitionProperty" in animation &&
              animation.transitionProperty === "grid-template-rows",
          )
      : undefined;
  let frame = 0;
  const clock = new FoldClock();
  close.done = new Promise<void>((resolve) => {
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", end);
      document.removeEventListener("visibilitychange", onVisibility);
      if (exit?.playState === "paused") exit.cancel();
      resolve();
      finish();
    };
    const onVisibility = () => {
      if (document.hidden) end();
    };
    signal.addEventListener("abort", end);
    document.addEventListener("visibilitychange", onVisibility);
    if (signal.aborted || document.hidden) return end();
    const duration = exit?.effect?.getComputedTiming().endTime;
    if (!exit || typeof duration !== "number" || !duration) {
      // An instant close can precede delivery of the final row size.
      frame = requestAnimationFrame(end);
      return;
    }
    exit.pause();
    void exit.finished.then(end, () => {
      // A DOM reorder can cancel before the list measures the closed row.
      // Leave the scheduled frame in charge of this exit.
    });
    const step = (now: number) => {
      if (ended) return;
      if (!grid?.isConnected || grid.dataset.shown !== "false") return end();
      const cancelled = exit.playState === "idle";
      if ((cancelled || clock.elapsed) && awaitingPlacement(grid, close)) {
        clock.tick(now, false);
        frame = requestAnimationFrame(step);
        return;
      }
      if (cancelled) return end();
      const elapsed = clock.tick(now, true);
      if (elapsed >= duration - 0.001) {
        exit.finish();
        return;
      }
      exit.currentTime = elapsed;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  });
}
