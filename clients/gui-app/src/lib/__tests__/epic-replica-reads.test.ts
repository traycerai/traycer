import { INERT_ARTIFACT_RECORDS } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import * as Y from "yjs";
import { describe, expect, it, vi } from "vitest";
import type {
  ArtifactBodyResidentLease,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ArtifactBodyRetention } from "@/stores/epics/open-epic/runtime/worker/artifact-body-lease-bridge";
import {
  ArtifactBodyUnavailableError,
  holdArtifactBody,
} from "@/lib/epic-replica-reads";

interface FakeState {
  /**
   * The read seam takes the RESIDENT member and no longer the sync one, so the
   * sync member is deliberately absent here: a fixture that still offered it
   * would let a test pin a call `holdArtifactBody` does not make.
   */
  readonly acquireResidentArtifactBodyLease: (
    artifactId: string,
    // Mirrors the store member: the fixture is cast to the real type, so a
    // narrower arity here is a mismatch the cast can no longer bridge.
    retention: ArtifactBodyRetention,
  ) => ArtifactBodyResidentLease;
  readonly getArtifactFragment: (artifactId: string) => Y.XmlFragment | null;
}

function createHandle(state: FakeState): OpenEpicStoreHandle {
  const store = {
    getState: (): FakeState => state,
  } as OpenEpicStoreHandle["store"];
  // This is a deliberately narrow fixture: the read seam only asks the store
  // for the two members above, while the handle remains the real public type.
  return {
    epicId: "epic-1",
    userId: "user-1",
    hostId: "test-host",
    // No `doc` / `awareness`: a production handle has neither, because the
    // replica lives on the worker thread and a `Y.Doc` cannot cross a
    // structured clone. A fake that offered them would let a test reach for a
    // capability its callers no longer have.
    store,
    // Present because the handle is the real public type; the read seam never
    // touches either, and a fixture that omitted them would not compile.
    projection: {
      accept: () => null,
      apply: () => {},
      reject: () => {},
    },
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    dispose: () => {},
    detachTransport: () => {},
    requestFreshSnapshot: () => {},
    wakeTransport: () => undefined,
    isClean: () => true,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ARTIFACT_RECORDS,
  };
}

function createState(overrides: Partial<FakeState>): FakeState {
  return {
    acquireResidentArtifactBodyLease: () => ({
      release: () => {},
      resident: Promise.resolve(),
    }),
    getArtifactFragment: () => null,
    ...overrides,
  };
}

/** Deferred promise, so a test can settle `resident` on its own schedule. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  // Settled through a HOLDER rather than two `let … | null` locals with a
  // guard: TypeScript does not track the executor's assignments, so the guard
  // reads as a comparison between literal values and is rejected as an
  // unnecessary condition. Same shape `provisional-boot-session.test.ts`'s
  // `createDeferredResponse` uses.
  const handles: {
    resolve: (value: T) => void;
    reject: (reason: unknown) => void;
  } = { resolve: () => undefined, reject: () => undefined };
  const promise = new Promise<T>((res, rej) => {
    handles.resolve = res;
    handles.reject = rej;
  });
  return {
    promise,
    resolve: (value) => {
      handles.resolve(value);
    },
    reject: (reason) => {
      handles.reject(reason);
    },
  };
}

describe("holdArtifactBody", () => {
  it("resolves the fragment that only becomes readable after residency settles", async () => {
    const fragment = new Y.Doc().getXmlFragment("body");
    const release = vi.fn();
    const gate = deferred<void>();
    let residentSettled = false;
    const state = createState({
      acquireResidentArtifactBodyLease: () => ({
        release,
        resident: gate.promise,
      }),
      getArtifactFragment: () => (residentSettled ? fragment : null),
    });

    const holdPromise = holdArtifactBody(
      createHandle(state),
      "artifact-1",
      "linger",
      null,
    );
    // Not resident yet - the fragment must not be readable through this same
    // fixture until residency settles.
    expect(state.getArtifactFragment("artifact-1")).toBeNull();

    residentSettled = true;
    gate.resolve();

    // The whole point of the seam: the fragment is read only AFTER residency
    // settles. Reading it in the same tick as the acquire - which is what this
    // function used to do - sees `residentSettled === false` and reports a body
    // that was milliseconds away as `ArtifactBodyUnavailableError`.
    await expect(holdPromise).resolves.toMatchObject({ fragment });
  });

  it("rejects with ArtifactBodyUnavailableError and releases when the grant is unavailable", async () => {
    const release = vi.fn();
    const state = createState({
      acquireResidentArtifactBodyLease: () => ({
        release,
        resident: Promise.reject(
          new ArtifactBodyUnavailableError("artifact-1"),
        ),
      }),
    });

    await expect(
      holdArtifactBody(createHandle(state), "artifact-1", "linger", null),
    ).rejects.toBeInstanceOf(ArtifactBodyUnavailableError);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not release twice when acquiring the lease throws", async () => {
    const cause = new Error("lease unavailable");
    const release = vi.fn();
    const state = createState({
      acquireResidentArtifactBodyLease: () => {
        throw cause;
      },
    });

    await expect(
      holdArtifactBody(createHandle(state), "artifact-1", "linger", null),
    ).rejects.toBe(cause);
    // Nothing to release: the acquire never handed a lease back, and the
    // `catch` must not invent one. Kept from before the resident lease
    // existed - only the member that throws changed.
    expect(release).not.toHaveBeenCalled();
  });

  it("makes the returned release idempotent", async () => {
    const release = vi.fn();
    const fragment = new Y.Doc().getXmlFragment("body");
    const state = createState({
      acquireResidentArtifactBodyLease: () => ({
        release,
        resident: Promise.resolve(),
      }),
      getArtifactFragment: () => fragment,
    });

    const hold = await holdArtifactBody(
      createHandle(state),
      "artifact-1",
      "linger",
      null,
    );
    hold.release();
    hold.release();
    hold.release();

    expect(release).toHaveBeenCalledTimes(1);
  });
});
