import type { PoolTaskUnserved } from "./epic-runtime-projection";

/**
 * The cause a pool task ends with when its connection turns out not to serve
 * the task's lanes to this app (`INCOMPATIBLE`). A lane that already said no
 * instance can hold the task keeps its verdict: no update to the app or the
 * connection changes that.
 */
export function unservedCauseAfterIncompatible(
  current: PoolTaskUnserved | null,
): PoolTaskUnserved {
  return current === "too-large" ? current : "lanes";
}
