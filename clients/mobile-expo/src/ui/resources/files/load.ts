import { useEffect, useEffectEvent, useState } from "react";
import { onAccountLeft } from "../../auth/account-scope";
import type { Live } from "../read";

/**
 * Keeps the newest `limit` answers, so going back to a file is instant, until
 * the account leaves the phone. Lives as long as the app: make one per module.
 */
export class Recent<T> {
  private readonly entries = new Map<string, T>();
  constructor(private readonly limit: number) {
    onAccountLeft(() => this.entries.clear());
  }
  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.limit) break;
      this.entries.delete(oldest);
    }
  }
}

export type Load<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T; stale: boolean };

export function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Reads once per `subject`, and again when `revision` moves or `reload` is
 * called. The last answer for the same subject stays on screen meanwhile.
 */
export function useLoad<T>({
  remote,
  subject,
  revision,
  recent,
  load,
}: {
  remote: Live | null;
  subject: string;
  revision: number | string;
  recent: Recent<T> | null;
  load: (source: Live | null) => Promise<T>;
}): { result: Load<T>; reload: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [held, setHeld] = useState<{
    subject: string;
    run: string;
    outcome: { data: T } | { message: string };
  } | null>(null);
  const start = useEffectEvent(load);
  const run = `${revision}:${attempt}`;
  useEffect(() => {
    const lifetime = new AbortController();
    const stop = () => lifetime.abort();
    remote?.signal.addEventListener("abort", stop);
    void start(remote && { ...remote, signal: lifetime.signal }).then(
      (data) => {
        if (lifetime.signal.aborted) return;
        recent?.set(subject, data);
        setHeld({ subject, run, outcome: { data } });
      },
      (error: unknown) => {
        if (lifetime.signal.aborted) return;
        setHeld({
          subject,
          run,
          outcome: {
            message: errorText(error, "Your computer didn’t answer."),
          },
        });
      },
    );
    return () => {
      remote?.signal.removeEventListener("abort", stop);
      stop();
    };
  }, [remote, subject, run, recent]);
  return {
    result: outcomeFor(held, subject, run, recent),
    reload: () => setAttempt((n) => n + 1),
  };
}

function outcomeFor<T>(
  held: {
    subject: string;
    run: string;
    outcome: { data: T } | { message: string };
  } | null,
  subject: string,
  run: string,
  recent: Recent<T> | null,
): Load<T> {
  if (held?.subject === subject && "data" in held.outcome)
    return {
      status: "ready",
      data: held.outcome.data,
      stale: held.run !== run,
    };
  if (
    held?.subject === subject &&
    "message" in held.outcome &&
    held.run === run
  )
    return { status: "error", message: held.outcome.message };
  const kept = recent?.get(subject);
  return kept === undefined
    ? { status: "loading" }
    : { status: "ready", data: kept, stale: true };
}
