import type { LandingWriteMarks } from "@traycer-clients/shared/pending-landing-return-operations";
import { AsyncLocalStorage } from "node:async_hooks";

let sequence = 0;

/** Main-relative elapsed times. An attempt number joins a late lineage result
 * without keeping the pending record or any of its identifiers. */
export class LandingWriteTiming {
  private readonly start = performance.now();
  readonly fields: LandingWriteMarks = { attempt: ++sequence };
  done = false;

  mark(key: keyof LandingWriteMarks): void {
    const elapsed = performance.now() - this.start;
    this.fields[key] ??= Math.round(elapsed);
  }

  count(key: keyof LandingWriteMarks): void {
    this.fields[key] = (this.fields[key] ?? 0) + 1;
  }

  finish(): LandingWriteMarks {
    this.mark("mainMs");
    this.done = true;
    return { ...this.fields };
  }
}

export const landingTiming = new AsyncLocalStorage<LandingWriteTiming>();
