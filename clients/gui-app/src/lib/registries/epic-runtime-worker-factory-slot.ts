/**
 * The runtime-worker factory override slot, alone, with no value imports.
 *
 * GUI Vitest setup imports this slot before per-suite mocks. Importing
 * the registry here would load budget-limits before its mock can run.
 *
 * **Keep this file free of value imports.** `RuntimeWorkerLike` below is a
 * type-only import and is erased; a value import here would put whatever it
 * names in front of every suite's mocks again, and the failure would surface
 * somewhere unrelated.
 */
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

let runtimeWorkerFactoryOverride: (() => RuntimeWorkerLike) | null = null;

/**
 * Test / production seam for the runtime WORKER.
 *
 * jsdom has no `Worker`, so every suite that mounts a session needs a
 * constructor it can supply. gui-app's vitest setup file installs an
 * in-process one for all suites; the single opt-out is passing `null`, which
 * restores the production constructor — the only path that calls
 * `new Worker(new URL(...))`, a form Vite must see literally and jsdom cannot
 * execute.
 */
export function __setEpicRuntimeWorkerFactoryForTests(
  factory: (() => RuntimeWorkerLike) | null,
): void {
  runtimeWorkerFactoryOverride = factory;
}

/** The installed override, or `null` to use the production constructor. */
export function getEpicRuntimeWorkerFactoryOverride():
  | (() => RuntimeWorkerLike)
  | null {
  return runtimeWorkerFactoryOverride;
}
