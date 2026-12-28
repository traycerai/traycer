/** Observe a published change, including one that happened before subscribing. */
export function waitForGraphSignal(
  subscribe: (listener: () => void) => () => void,
  reached: () => boolean,
): Promise<void> {
  const ready = Promise.withResolvers<void>();
  const check = () => {
    if (reached()) ready.resolve();
  };
  const stop = subscribe(check);
  check();
  return ready.promise.finally(stop);
}

/** A test transport's calls, with a signal for each call as it is made. */
export class GraphTestCalls<Call> {
  readonly calls: Call[] = [];
  private readonly waiting = new Map<number, PromiseWithResolvers<void>>();

  record(call: Call): void {
    const count = this.calls.push(call);
    this.waiting.get(count)?.resolve();
    this.waiting.delete(count);
  }

  whenCount(count: number): Promise<void> {
    if (this.calls.length >= count) return Promise.resolve();
    let expected = this.waiting.get(count);
    if (expected === undefined) {
      expected = Promise.withResolvers<void>();
      this.waiting.set(count, expected);
    }
    return expected.promise;
  }
}
