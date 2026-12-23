/**
 * Run storage-only critical sections immediately. A re-entrant request waits
 * until the owner returns, including requests made from a Storage spy.
 * Tests that need held grants or denial install the async Web Locks fake.
 */
export function installDraftStorageLock(): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "locks");
  const queues = new Map<string, Array<() => void>>();
  function request(
    name: string,
    grant: (lock: { name: string }) => unknown,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      function start(): void {
        const release = () => {
          const next = queues.get(name)?.shift();
          if (next === undefined) queues.delete(name);
          else next();
        };
        try {
          const result = grant({ name });
          resolve(result);
          if (result instanceof Promise) void result.then(release, release);
          else release();
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error("Lock failed", { cause: error }),
          );
          release();
        }
      }
      const queue = queues.get(name);
      if (queue !== undefined) queue.push(start);
      else {
        queues.set(name, []);
        start();
      }
    });
  }
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request },
  });
  return () => {
    if (descriptor === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", descriptor);
  };
}
