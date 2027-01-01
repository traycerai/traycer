/**
 * One generation guard, replacing the hand-rolled copies.
 *
 * The problem it solves: a store closes a stream and opens a replacement, and
 * frames from the old socket are still in flight. Applying one of those writes
 * a superseded host's answer into the live replica.
 *
 * The guard is a plain counter rather than a token object because the check has
 * to be cheap enough to sit in front of every frame, and because a captured
 * number is the one thing a closure can hold without keeping the superseded
 * stream alive.
 */

export interface GenerationGuard {
  /** The generation currently accepted. Starts at 0. */
  current(): number;
  /**
   * Retire the current generation and return the new one. The caller passes the
   * returned value into the handlers it wires up for the replacement stream.
   */
  next(): number;
  /** Whether frames stamped `generation` may still be applied. */
  isCurrent(generation: number): boolean;
}

export function createGenerationGuard(): GenerationGuard {
  let generation = 0;
  return {
    current(): number {
      return generation;
    },
    next(): number {
      generation += 1;
      return generation;
    },
    isCurrent(candidate: number): boolean {
      return candidate === generation;
    },
  };
}

/**
 * Wrap one handler so it is inert once its generation is retired.
 *
 * Wrap handlers individually to preserve each frame's argument types
 * without a complex mapped type.
 *
 * Returns a handler with the same signature, so it drops into an existing
 * callbacks object with no other change.
 */
export function guardHandler<TArgs extends unknown[]>(
  guard: GenerationGuard,
  generation: number,
  handler: (...args: TArgs) => void,
): (...args: TArgs) => void {
  return (...args: TArgs): void => {
    if (!guard.isCurrent(generation)) return;
    handler(...args);
  };
}
