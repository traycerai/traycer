import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * Collects this process's garbage once and gives the emptied pages back to
 * the system. Stops the process while it runs, about 20 ms for a supervisor.
 *
 * V8 starts a full collection from allocation, and a process that has settled
 * into waiting allocates too little to reach one, so what it needed only to
 * start stays with it. `last-resort` is the one flavor that also releases the
 * pages; a plain full collection keeps them for later use.
 *
 * Never throws: a V8 that does not offer the call leaves the memory as it is.
 */
export function releaseUnusedHeap(): void {
  try {
    // The flag gives `gc` to contexts made while it is set, so to this one
    // only.
    setFlagsFromString("--expose-gc");
    const collect: unknown = runInNewContext("gc");
    if (typeof collect === "function") {
      collect({ type: "major", execution: "sync", flavor: "last-resort" });
    }
  } catch {
    // Best effort, as above.
  } finally {
    setFlagsFromString("--no-expose-gc");
  }
}
