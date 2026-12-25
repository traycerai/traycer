import type { JsonContent } from "@traycer/protocol/common/registry";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import type { PoolDraftSaveResult } from "@/lib/drafts/pool-drafts";

/** The wait after each failed save in a row. Past the last, retrying stops. */
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export interface Autosave {
  change(content: JsonContent): void;
  /** Sends what is waiting now, as when the app leaves the screen. */
  flush(): void;
  /** The draft was left. What is waiting is still sent. */
  close(): void;
}

/**
 * Saves the latest text a moment after the last change, one save at a time. A
 * failed save goes again with whatever text is latest by then, whether or not
 * the draft is still open. A refused save, or the end of the sign-in, stops it
 * and drops the rest.
 */
export function createAutosave(port: {
  readonly signIn: AbortSignal;
  readonly save: (content: JsonContent) => Promise<PoolDraftSaveResult>;
  readonly refuse: () => void;
  /** Runs once, after the draft was left and nothing more will be sent. */
  readonly done: () => void;
}): Autosave {
  let pending: JsonContent | null = null;
  let saving = false;
  let stopped = port.signIn.aborted;
  let closed = false;
  let finished = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancelTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function schedule(delay: number): void {
    cancelTimer();
    timer = setTimeout(flush, delay);
  }

  function stop(): void {
    stopped = true;
    pending = null;
    cancelTimer();
    finishWhenIdle();
  }

  function finishWhenIdle(): void {
    if (!closed || finished || saving || timer !== null) return;
    finished = true;
    port.signIn.removeEventListener("abort", stop);
    port.done();
  }

  function flush(): void {
    cancelTimer();
    if (!saving && !stopped && pending !== null) void send(pending);
    finishWhenIdle();
  }

  async function send(content: JsonContent): Promise<void> {
    pending = null;
    saving = true;
    const result = await port.save(content).catch(() => "failed" as const);
    saving = false;
    if (stopped) finishWhenIdle();
    else if (result === "saved") {
      failures = 0;
      flush();
    } else if (result === "failed") {
      pending ??= content;
      const delay = RETRY_DELAYS_MS.at(failures);
      failures += 1;
      if (delay !== undefined) schedule(delay);
      finishWhenIdle();
    } else {
      port.refuse();
      stop();
    }
  }

  port.signIn.addEventListener("abort", stop);
  return {
    change(content) {
      if (stopped) return;
      pending = content;
      failures = 0;
      schedule(DRAFT_UPSERT_DEBOUNCE_MS);
    },
    flush,
    close() {
      closed = true;
      flush();
    },
  };
}
