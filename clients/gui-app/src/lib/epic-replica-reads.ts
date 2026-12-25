/**
 * The reads that cross the worker boundary, behind one asynchronous seam.
 *
 * Every read of replica-held BYTES in this app goes through here. That is the
 * whole purpose of the module: when the runtime moves into its worker, the doc
 * those reads resolve against is on the other side of a `postMessage`, and a
 * synchronous accessor has no answer to give. Collecting them now - while the
 * data is still local and the answers are still trivially available - turns
 * the relocation into a change to THIS file rather than a change to every
 * caller of it.
 *
 * The call sites are async-shaped from today, which is the point. An `await`
 * added later is a change to control flow (a mutation that used to fail
 * before its first side effect can now fail after one); an `await` added now,
 * against a fast local read, is the same control flow the worker version will
 * have, exercised by the same tests.
 *
 * ## What is NOT here, and why
 *
 * `getArtifactFragment` stays synchronous, and stays exposed by the store.
 * Tiptap and y-prosemirror bind a `Y.XmlFragment` BY REFERENCE, synchronously,
 * at editor construction - so open artifact bodies remain main-thread objects
 * behind the lease, by design and not by omission. What becomes asynchronous
 * is MATERIALIZING one, which is what {@link holdArtifactBody} expresses: take
 * the lease first, await RESIDENCY, then read the fragment the lease
 * guarantees. That await was described here before it existed - the function
 * took the lease and read in the same tick, which is the one ordering this
 * paragraph rules out.
 */
import type * as Y from "yjs";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ArtifactBodyRetention } from "@/stores/epics/open-epic/runtime/worker/artifact-body-lease-bridge";

/**
 * A materialized artifact body, held for as long as the caller needs it.
 *
 * Releasing is idempotent, because the two paths that release - the success
 * path releasing early, and a `finally` backstop - both legitimately run.
 */
export interface ArtifactBodyHold {
  readonly fragment: Y.XmlFragment;
  release(): void;
}

/**
 * Raised when an artifact has no body this client can materialize: no such
 * artifact, or a body that has not been served yet.
 *
 * Named rather than a bare `Error` so callers can render their own copy for
 * "still loading" without matching on a message string.
 */
export class ArtifactBodyUnavailableError extends Error {
  readonly artifactId: string;

  constructor(artifactId: string) {
    super(`The body for artifact ${artifactId} is not available`);
    this.name = "ArtifactBodyUnavailableError";
    this.artifactId = artifactId;
  }
}

/**
 * Materializes an artifact's body and holds it until released.
 *
 * The lease is taken FIRST and released on every failure path, including the
 * one where the fragment turns out to be unavailable. A lease leaked by an
 * early return is invisible - the room simply never cools - so the ordering
 * here is the contract, not a style choice.
 */
export async function holdArtifactBody(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  /**
   * What this hold's release does with the body. Callers that read once and
   * move on (a bulk export) pass `"immediate"`, so the loop's sequential
   * RETENTION is real rather than only its sequential materialization; a
   * surface a human may return to passes `"linger"`.
   */
  retention: ArtifactBodyRetention,
  /**
   * Gives up the wait for residency when it aborts: the lease is released
   * then, not once the body arrives, and the hold rejects with its reason.
   * `null` waits for as long as the body takes.
   */
  signal: AbortSignal | null,
): Promise<ArtifactBodyHold> {
  const state = handle.store.getState();
  let release: (() => void) | null = null;
  try {
    // AWAITED, and this is the `await` this module's header promised: the
    // lease is a bridge call, so a fragment read in the same tick as the
    // acquire reads a doc no grant has installed yet. On the lane arm's
    // ordinary cold open that is the NORMAL path - the grant resolves
    // `"awaiting-seed"` with no bytes and the install lands milliseconds
    // later - so the same-tick read reported "still loading" for a body that
    // was on its way. `resident` rejects for the one grant that owes nothing,
    // so an artifact this client genuinely cannot be served still fails fast
    // rather than parking the caller.
    const lease = state.acquireResidentArtifactBodyLease(artifactId, retention);
    release = lease.release;
    await (signal === null
      ? lease.resident
      : untilAborted(lease.resident, signal));
    const fragment = state.getArtifactFragment(artifactId);
    if (fragment === null) throw new ArtifactBodyUnavailableError(artifactId);
    return { fragment, release: onceOnly(release) };
  } catch (cause: unknown) {
    release?.();
    throw cause instanceof Error ? cause : new Error(String(cause));
  }
}

function onceOnly(release: () => void): () => void {
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    release();
  };
}
