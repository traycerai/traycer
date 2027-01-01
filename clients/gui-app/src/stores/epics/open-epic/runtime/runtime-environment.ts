/**
 * The renderer's `RuntimeEnvironment` — the one place in the epic runtime that
 * is allowed to know `window` and `appLogger` exist.
 *
 * Everything below this file reaches for timers, microtasks, the clock and the
 * log through the injected environment. The worker lacks `window` and the GUI’s
 * `appLogger`, so global access can compile but leave the pane blank at
 * runtime.
 */
import type {
  RuntimeClock,
  RuntimeEnvironment,
  RuntimeLogFields,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import { appLogger } from "@/lib/logger";

/** The renderer also supplies elapsed time, unaffected by wall-clock changes. */
export interface RendererRuntimeEnvironment extends RuntimeEnvironment {
  readonly clock: RuntimeClock & { monotonicNow(): number };
}

/**
 * The renderer environment.
 *
 * `window.setTimeout` rather than the bare global on purpose: jsdom and the
 * suite's fake timers both patch the `window`-bound pair, and the existing
 * artifact-room cooldown tests depend on that binding.
 */
export function createRendererRuntimeEnvironment(): RendererRuntimeEnvironment {
  return {
    clock: {
      now(): number {
        return Date.now();
      },
      monotonicNow(): number {
        return performance.now();
      },
    },
    scheduler: {
      schedule(delayMs: number, callback: () => void): RuntimeTimer {
        const id = window.setTimeout(callback, delayMs);
        return {
          cancel(): void {
            window.clearTimeout(id);
          },
        };
      },
      scheduleMicrotask(callback: () => void): void {
        queueMicrotask(callback);
      },
    },
    logger: {
      debug(message: string, fields: RuntimeLogFields): void {
        appLogger.debug(message, fields);
      },
      warn(message: string, fields: RuntimeLogFields): void {
        appLogger.warn(message, fields);
      },
      error(message: string, fields: RuntimeLogFields, error: unknown): void {
        appLogger.error(message, fields, error);
      },
    },
  };
}
