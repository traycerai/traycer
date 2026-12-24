import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import {
  draftMirrorAttemptSignal,
  draftMirrorRequestLifetime,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openDesktopPreferences } from "../../../../preferences";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  HostRequestDispatchOptions,
  HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import {
  LANDING_IMAGE_BUDGET_BYTES,
  registerExtraImageRootSource,
  resetLandingImageBudgetReservationsForTesting,
  tryReserveLandingImageBudget,
} from "@/lib/composer/landing-image-budget";
import {
  getImageBytes,
  sessionImageBytes,
  startImageWrite,
} from "@/lib/composer/landing-image-store";
import { reconcile } from "@/lib/composer/landing-image-gc";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { useAuthStore } from "@/stores/auth/auth-store";
import { appLogger } from "@/lib/logger";
import { z } from "zod";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS } from "@/lib/drafts/draft-blob-transport-budget";
import {
  captureUnhandledRejections,
  drainRejections,
} from "@/lib/drafts/__tests__/unhandled-rejections";
import {
  readDraftBlobsForRecovery,
  readWholeDraftBlobs,
} from "@/lib/drafts/draft-blob-transport";
import {
  DRAFT_BLOB_UPLOAD_CONCURRENCY,
  draftBlobUploadsInFlight,
  forgetBlobUnsupportedHost,
  forgetConfirmedDraftBlobs,
  isDraftBlobConfirmed,
  isDraftBlobUnbridgeable,
  markDraftBlobUnbridgeable,
  hostWithholdsDraftBlobs,
  putDraftBlobs,
  putDraftBlobsWithProgress,
  readDraftBlobsIntoLocalStore,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
  type DraftBlobUploadProgress,
} from "@/lib/drafts/draft-blob-transport";

// F7 needs a local byte reader that REJECTS, to prove `uploadOneDraftBlob`
// never lets that escape as a detached unhandled rejection. Defaults to the
// real implementation; only the F7 test below overrides it.
const localReadMocks = vi.hoisted(() => ({
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(),
  real: null as ((hash: string) => Promise<Uint8Array | undefined>) | null,
  // Wrapped by the post-write fence test so an account switch can land INSIDE
  // the write. Without that the switch happens before the PRE-write check and
  // the test passes with the post-write fence deleted - which it did.
  putAtHash: vi.fn<(hash: string, bytes: ImageBytes) => Promise<boolean>>(),
  realPut: null as
    | ((hash: string, bytes: ImageBytes) => Promise<boolean>)
    | null,
}));

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  localReadMocks.real = actual.getImageBytes;
  localReadMocks.getImageBytes.mockImplementation(actual.getImageBytes);
  const realPut = (hash: string, bytes: ImageBytes): Promise<boolean> => {
    const restore = actual.startImageRestore();
    return restore.putAtHash(hash, bytes).finally(() => {
      restore.end();
    });
  };
  localReadMocks.realPut = realPut;
  localReadMocks.putAtHash.mockImplementation(realPut);
  return {
    ...actual,
    getImageBytes: localReadMocks.getImageBytes,
    startImageRestore: () => ({
      putAtHash: localReadMocks.putAtHash,
      end: () => undefined,
    }),
  };
});

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

async function sha256HexOfBytes(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function unsupportedError(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "old host",
    requestId: "r",
    method,
    fatalDetails: null,
  });
}

const HOST = "host-blobs";
// These cases never reach a successful confirmation (the host throws, or
// answers digest-mismatch), so naming an owner keeps them behaving exactly as
// they did before the memo existed.
const OWNER = "user-blobs";

const liveLandingImageRoots = new Set<string>();
/** Set while the image roots cannot be read, as the bot drafts' are when storage fails. */
const unreadableRoots = { on: false };
registerExtraImageRootSource({
  hashes: () => {
    if (unreadableRoots.on) throw new Error("the image roots cannot be read");
    return [...liveLandingImageRoots];
  },
});

/**
 * A client that counts calls and lets the test decide each response's fate.
 *
 * Both members answer, and `requestWithOptions` delegates rather than
 * duplicating: `drafts.putBlob` rides the KEYED member now, so a fake that
 * counted only `request` would report zero calls for every put in this file.
 * The options are ignored here on purpose - the dispatch SHAPE is pinned in its
 * own describe below, and mixing that claim into these cases would make a
 * change to the key fail tests that are about retries and digests.
 */
function countingClient(
  respond: (sha256: string) => Promise<{ readonly ok: boolean }>,
): { readonly client: DraftBlobClient; calls: () => number } {
  let calls = 0;
  const request = (async (_method, params) => {
    calls += 1;
    const { sha256 } = params as { readonly sha256: string };
    const result = await respond(sha256);
    return result.ok
      ? { ok: true as const }
      : { ok: false as const, reason: "digest-mismatch" as const };
  }) as HostRequester<HostRpcRegistry>["request"];
  const client: DraftBlobClient = {
    request,
    requestWithOptions: (method, params) => request(method, params),
  };
  return { client, calls: () => calls };
}

function pngBytes(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
}

/** A distinct PNG-prefixed byte array per `tag`, for tests needing several digests. */
function pngBytesTagged(tag: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([...pngBytes(), tag]);
}

/**
 * A client whose `drafts.putBlob` requests never resolve on their own: each
 * call is recorded and parks on a promise this helper controls, so a test can
 * observe how many requests are open at once before letting any of them
 * finish. Every OTHER fake in this file resolves synchronously (or on a
 * caller-provided `respond`), which is exactly what would hide a concurrency
 * regression - a serial implementation and a bounded-concurrent one both
 * produce the same eventual result, and only watching how many are open AT
 * ONCE tells them apart.
 */
function deferredTrackingClient(): {
  readonly client: DraftBlobClient;
  /** Resolve every request currently parked, as `{ ok: true }`. */
  readonly releaseOpen: () => void;
  /** The largest number of requests ever open at the same time. */
  readonly peakConcurrent: () => number;
  readonly totalCalls: () => number;
} {
  let openCount = 0;
  let peak = 0;
  let calls = 0;
  let pending: Array<() => void> = [];
  const requestWithOptions = ((_method, _params) => {
    calls += 1;
    openCount += 1;
    peak = Math.max(peak, openCount);
    return new Promise<{ readonly ok: true }>((resolve) => {
      pending.push(() => {
        openCount -= 1;
        resolve({ ok: true });
      });
    });
  }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
  const request = (() =>
    Promise.reject(
      new Error("deferredTrackingClient: unexpected request() call"),
    )) as HostRequester<HostRpcRegistry>["request"];
  return {
    client: { request, requestWithOptions },
    releaseOpen: () => {
      const toRelease = pending;
      pending = [];
      for (const release of toRelease) release();
    },
    peakConcurrent: () => peak,
    totalCalls: () => calls,
  };
}

/**
 * A client whose very FIRST `drafts.putBlob` call answers "old host"
 * (`E_HOST_UNSUPPORTED`) and every later call would otherwise succeed - used
 * to prove every worker stops pulling further digests once one of them
 * discovers the host withholds the method, not only the worker that hit it.
 */
function firstCallUnsupportedClient(): {
  readonly client: DraftBlobClient;
  readonly totalCalls: () => number;
} {
  let calls = 0;
  const requestWithOptions = ((_method, _params) => {
    calls += 1;
    if (calls === 1) {
      return Promise.reject(unsupportedError("drafts.putBlob"));
    }
    return Promise.resolve({ ok: true as const });
  }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
  const request = (() =>
    Promise.reject(
      new Error("firstCallUnsupportedClient: unexpected request() call"),
    )) as HostRequester<HostRpcRegistry>["request"];
  return {
    client: { request, requestWithOptions },
    totalCalls: () => calls,
  };
}

/**
 * A client whose `drafts.putBlob` requests all park on a promise this helper
 * controls, keyed by the request's OWN digest - so a test can settle one
 * particular in-flight request (by the `sha256` it carries) while every other
 * one stays parked forever. `deferredTrackingClient` above releases every
 * open request together; this one is for the case that needs to single out
 * exactly one of several concurrent requests, such as a refusal landing on
 * one call's digest while a sibling call's digests never answer at all.
 */
function digestGatingClient(): {
  readonly client: DraftBlobClient;
  readonly calls: () => number;
  /** Reject the pending request for this digest with `error`. Throws if none is pending. */
  readonly rejectDigest: (sha256: string, error: Error) => void;
  /** Resolve the pending request for this digest as `{ ok: true }`. Throws if none is pending. */
  readonly resolveDigest: (sha256: string) => void;
  /** Resolve every still-pending request as `{ ok: true }`. */
  readonly releaseAll: () => void;
} {
  let calls = 0;
  const resolvers = new Map<string, () => void>();
  const settlers = new Map<string, (error: Error) => void>();
  const requestWithOptions = ((_method, params) => {
    calls += 1;
    const { sha256 } = params as { readonly sha256: string };
    return new Promise<{ readonly ok: true }>((resolve, reject) => {
      resolvers.set(sha256, () => {
        resolve({ ok: true });
      });
      settlers.set(sha256, (error: Error) => {
        reject(error);
      });
    });
  }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
  const request = (() =>
    Promise.reject(
      new Error("digestGatingClient: unexpected request() call"),
    )) as HostRequester<HostRpcRegistry>["request"];
  return {
    client: { request, requestWithOptions },
    calls: () => calls,
    rejectDigest: (sha256, error) => {
      const reject = settlers.get(sha256);
      if (reject === undefined) {
        throw new Error(`digestGatingClient: no pending request for ${sha256}`);
      }
      settlers.delete(sha256);
      resolvers.delete(sha256);
      reject(error);
    },
    resolveDigest: (sha256) => {
      const release = resolvers.get(sha256);
      if (release === undefined) {
        throw new Error(`digestGatingClient: no pending request for ${sha256}`);
      }
      resolvers.delete(sha256);
      settlers.delete(sha256);
      release();
    },
    releaseAll: () => {
      const toRelease = [...resolvers.values()];
      resolvers.clear();
      settlers.clear();
      for (const release of toRelease) release();
    },
  };
}

/** One macrotask - enough for a FileReader/IndexedDB callback queued this tick to run. */
async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  installFreshIndexedDb();
  liveLandingImageRoots.clear();
  localReadMocks.getImageBytes.mockReset();
  if (localReadMocks.real !== null) {
    localReadMocks.getImageBytes.mockImplementation(localReadMocks.real);
  }
  // Module-level mocks keep their call log across tests, so a count assertion
  // reads the whole file's history unless it is cleared here. `mockClear`, not
  // `mockReset`: the passthrough installed at module load has to survive.
  localReadMocks.putAtHash.mockClear();
  if (localReadMocks.realPut !== null) {
    localReadMocks.putAtHash.mockImplementation(localReadMocks.realPut);
  }
});

afterEach(() => {
  resetDraftBlobTransportForTests();
  liveLandingImageRoots.clear();
  unreadableRoots.on = false;
  // Belt and braces: a test that throws before its own release() would
  // otherwise leak a reservation into the next test's budget arithmetic.
  resetLandingImageBudgetReservationsForTesting();
});

describe("draft blob transport", () => {
  it("treats a withheld blob store as an old host, not a failure", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    let calls = 0;
    const request: HostRequester<HostRpcRegistry>["request"] = (
      _method,
      _params,
    ) => {
      calls += 1;
      return Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "old",
          requestId: "r",
          method: "drafts.putBlob",
          fatalDetails: null,
        }),
      );
    };
    const client: DraftBlobClient = { request, requestWithOptions: request };
    const first = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(first).toEqual([]);
    expect(calls).toBe(1);
    const second = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(second).toEqual([]);
    expect(calls).toBe(1);

    forgetBlobUnsupportedHost(HOST);
    const third = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(third).toEqual([]);
    expect(calls).toBe(2);
  });

  it("digest-mismatch skips the hash and does not confirm it", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const request = ((_method, _params) =>
      Promise.resolve({
        ok: false as const,
        reason: "digest-mismatch" as const,
      })) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };
    const info = vi.spyOn(appLogger, "info");
    onTestFinished(() => info.mockRestore());
    const confirmed = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(confirmed).toEqual([]);
    expect(info).not.toHaveBeenCalledWith(
      "[draft-blobs] putBlob stored",
      expect.anything(),
    );
  });

  it("skips a hash the landing store does not hold", async () => {
    let calls = 0;
    // BOTH members count. The upload goes through `requestWithOptions` (it
    // carries the blob's idempotency key and the enlarged response budget), so
    // a double that only counted `request` would report zero calls whether the
    // skip worked or not - passing for the wrong reason.
    const request = ((_method, _params) => {
      calls += 1;
      return Promise.resolve({ ok: true as const });
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };
    const confirmed = await putDraftBlobs(
      HOST,
      client,
      ["cd".repeat(32)],
      null,
    );
    expect(confirmed).toEqual([]);
    expect(calls).toBe(0);
  });

  it("readBlob missing collapses to no local bytes", async () => {
    const request = ((_method, _params) =>
      Promise.resolve({
        ok: false as const,
        reason: "missing" as const,
      })) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };
    const images = await readDraftBlobsIntoLocalStore(HOST, client, [
      "ab".repeat(32),
    ]);
    expect(images.size).toBe(0);
  });

  it("a full resident budget returns verified bytes ephemerally: no IDB/session entry afterward", async () => {
    signedInAs(OWNER);
    // Fill the whole budget with an unrelated, unreleased reservation BEFORE
    // this hash is rooted, then ask the host leg to recover it. The write-back
    // has somewhere to reserve for exactly zero bytes.
    const filler = tryReserveLandingImageBudget([
      { hash: null, bytes: LANDING_IMAGE_BUDGET_BYTES },
    ]);
    expect(filler).not.toBeNull();

    const bytes = pngBytesTagged(200);
    const hash = await sha256HexOfBytes(bytes);
    liveLandingImageRoots.add(hash);
    const request = ((method, _params) => {
      expect(method).toBe("drafts.readBlob");
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const images = await readDraftBlobsIntoLocalStore(HOST, client, [hash]);

    expect(images.get(hash)?.bytes).toEqual(bytes);
    expect(await getImageBytes(hash)).toBeUndefined();
    expect(sessionImageBytes(hash)).toBeNull();

    filler?.release();
    resetLandingImageBudgetReservationsForTesting();
  });

  it("hands verified bytes back ephemerally, stores nothing and rejects nothing, when the image roots cannot be read", async () => {
    signedInAs(OWNER);
    const bytes = pngBytesTagged(201);
    const hash = await sha256HexOfBytes(bytes);
    const request = ((method, _params) => {
      expect(method).toBe("drafts.readBlob");
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };
    unreadableRoots.on = true;

    const images = await readDraftBlobsIntoLocalStore(HOST, client, [hash]);

    expect(images.get(hash)?.bytes).toEqual(bytes);
    expect(await getImageBytes(hash)).toBeUndefined();
    expect(sessionImageBytes(hash)).toBeNull();
  });

  it("an overlapping corrupt reply for the same hash never under-charges the valid reply's reservation", async () => {
    signedInAs(OWNER);
    // Verification runs BEFORE reservation (`storeRecoveredHostBlob`), so a
    // corrupt response for a hash never touches the ledger at all - it cannot
    // let a later, larger valid response for the SAME hash dedupe onto its
    // smaller charge. Proven here by actually racing two calls for one hash,
    // with almost the whole budget already spent, so the valid reply only
    // lands resident if something under-charges it.
    const validBytes = pngBytesTagged(201);
    const hash = await sha256HexOfBytes(validBytes);
    const corruptBytes = pngBytesTagged(202); // does NOT hash to `hash`

    // Filled BEFORE the hash is rooted: an unmeasured root costs the
    // per-image ceiling while unhydrated, which would otherwise swamp this
    // reservation's own arithmetic.
    const filler = tryReserveLandingImageBudget([
      {
        hash: null,
        bytes: LANDING_IMAGE_BUDGET_BYTES - validBytes.byteLength + 1,
      },
    ]);
    expect(filler).not.toBeNull();
    liveLandingImageRoots.add(hash);

    const corruptRequest = ((method, _params) => {
      expect(method).toBe("drafts.readBlob");
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(corruptBytes),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    const corruptClient: DraftBlobClient = {
      request: corruptRequest,
      requestWithOptions: corruptRequest,
    };
    const validRequest = ((method, _params) => {
      expect(method).toBe("drafts.readBlob");
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(validBytes),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    const validClient: DraftBlobClient = {
      request: validRequest,
      requestWithOptions: validRequest,
    };

    const [corruptResult, validResult] = await Promise.all([
      readDraftBlobsIntoLocalStore(HOST, corruptClient, [hash]),
      readDraftBlobsIntoLocalStore(HOST, validClient, [hash]),
    ]);

    // The corrupt reply never becomes a local read result at all.
    expect(corruptResult.has(hash)).toBe(false);
    // The valid reply still reaches its caller, ephemerally: one byte short
    // of the remaining capacity, so its own (correctly-sized) reservation is
    // refused and nothing becomes resident.
    expect(validResult.get(hash)?.bytes).toEqual(validBytes);
    expect(await getImageBytes(hash)).toBeUndefined();

    filler?.release();
    resetLandingImageBudgetReservationsForTesting();
  });

  it("a SIGN-IN ATTEMPT during the write is retired too, though the owner id never moves (DRIVE RED)", async () => {
    // The owner id is not sufficient on its own. `setSigningIn` moves the
    // status and leaves `contextMetadata` alone, so this window keeps
    // reporting user-a for the whole attempt and an id-only fence sees nothing
    // happen. If the attempt settles as user-b, a's bytes are already in b's
    // partition and rooted there by the session entry the write seeds.
    //
    // Switched inside `store`, like the test above and for the same reason: a
    // switch before the pre-write check would pass even with the post-write
    // fence deleted.
    const bytes = new Uint8Array([...pngBytes(), 0x7a, 0x7b, 0x7c]);
    const hash = await sha256HexOfBytes(bytes);
    liveLandingImageRoots.add(hash);
    signedInAs("user-a");

    const passthrough = localReadMocks.realPut;
    if (passthrough === null) throw new Error("no passthrough captured");
    localReadMocks.putAtHash.mockImplementationOnce(
      async (writtenHash, writtenBytes) => {
        const stored = await passthrough(writtenHash, writtenBytes);
        liveLandingImageRoots.delete(writtenHash);
        useAuthStore.getState().setSigningIn("device");
        return stored;
      },
    );

    const request = ((_method, _params) =>
      Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      })) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const images = await readDraftBlobsIntoLocalStore(HOST, client, [hash]);

    // The owner id is still user-a - the control that makes this test about
    // the STATUS and nothing else.
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-a");
    expect(images.size).toBe(0);
    expect(sessionImageBytes(hash)).toBeNull();
  });

  it("a switch DURING the write is retired, not kept (DRIVE RED)", async () => {
    // The switch lands inside `store`, which is the only window the POST-write
    // fence covers. An earlier version of this test switched inside
    // `client.request` - before the pre-write check - so it passed with the
    // post-write fence deleted, which is a test that cannot fail for the thing
    // it names.
    const bytes = new Uint8Array([...pngBytes(), 0x9a, 0x9b, 0x9c]);
    const hash = await sha256HexOfBytes(bytes);
    liveLandingImageRoots.add(hash);
    signedInAs("user-a");

    const passthrough = localReadMocks.realPut;
    if (passthrough === null) throw new Error("no passthrough captured");
    localReadMocks.putAtHash.mockImplementationOnce(
      async (writtenHash, writtenBytes) => {
        const stored = await passthrough(writtenHash, writtenBytes);
        liveLandingImageRoots.delete(writtenHash);
        signedInAs("user-b");
        return stored;
      },
    );

    const request = ((_method, _params) =>
      Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      })) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const images = await readDraftBlobsIntoLocalStore(HOST, client, [hash]);

    // Not handed back, and the session root released synchronously. The
    // durable reclaim is the reconcile's, exactly as on the cloud leg.
    expect(images.size).toBe(0);
    expect(sessionImageBytes(hash)).toBeNull();
    await reconcile();
    const realRead = localReadMocks.real;
    if (realRead === null) throw new Error("no passthrough captured");
    expect(await realRead(hash)).toBeUndefined();
  });

  it("a switch BEFORE the write never writes at all (DRIVE RED)", async () => {
    // The other half: the pre-write check, which costs a wasted fetch rather
    // than a retirement. Separate test so neither fence can be deleted while
    // the other keeps the suite green.
    const bytes = new Uint8Array([...pngBytes(), 0xa1, 0xa2, 0xa3]);
    const hash = await sha256HexOfBytes(bytes);
    signedInAs("user-a");

    const request = ((_method, _params) => {
      signedInAs("user-b");
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      });
    }) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const images = await readDraftBlobsIntoLocalStore(HOST, client, [hash]);

    expect(images.size).toBe(0);
    // Never written, so there is nothing to retire.
    expect(localReadMocks.putAtHash).not.toHaveBeenCalled();
  });

  // ─── The once-per-host upload memo ─────────────────────────────────────

  it("two concurrent first uploads of one digest issue ONE request", async () => {
    // Pre-T5, `putDraftBlobs` had no join/start dedupe at all - every call
    // read local bytes and issued its own `drafts.putBlob`, so two concurrent
    // first writes of the same image always issued two requests. Without
    // `joinOrStartBlobUpload`'s synchronous-with-the-decision registration,
    // this fails with `calls()` at 2.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const [first, second] = await Promise.all([
      putDraftBlobs(HOST, client, [hash], OWNER),
      putDraftBlobs(HOST, client, [hash], OWNER),
    ]);

    expect(calls()).toBe(1);
    expect(first).toEqual([hash]);
    expect(second).toEqual([hash]);
  });

  it.each([false, true])(
    "a submit joins a background upload with distinct live attempt signals (submit cancelled: %s)",
    async (cancelSubmit) => {
      const hash = await putAndEnd(startImageWrite(), pngBytes());
      const { client, releaseOpen, totalCalls } = deferredTrackingClient();
      const background = new AbortController();
      const submit = new AbortController();
      const upload = (controller: AbortController) =>
        putDraftBlobsWithProgress({
          hostId: HOST,
          client,
          hashes: [hash],
          ownerUserId: OWNER,
          writeSignal: draftMirrorAttemptSignal(controller.signal),
          onProgress: null,
        });
      const first = upload(background);
      try {
        await vi.waitFor(() => expect(totalCalls()).toBe(1));
        const second = upload(submit);
        if (cancelSubmit) {
          submit.abort();
          expect(await second).toEqual([]);
        }
        releaseOpen();
        expect(await first).toEqual([hash]);
        if (!cancelSubmit) expect(await second).toEqual([hash]);
        expect(totalCalls()).toBe(1);
      } finally {
        background.abort();
        submit.abort();
        releaseOpen();
      }
    },
  );

  it("two owners do not share one upload flight (DRIVE RED)", async () => {
    // The host's blob store is owner-PARTITIONED, so an upload made under one
    // account says nothing about another's partition. Keyed by digest alone,
    // owner B could join A's flight and be told the host has a blob in a
    // partition B never wrote to.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const [forA, forB] = await Promise.all([
      putDraftBlobs(HOST, client, [hash], OWNER),
      putDraftBlobs(HOST, client, [hash], "owner-b"),
    ]);

    // One request per OWNER, not one per digest. This is the whole assertion:
    // at 1, one of these two answers was produced under the other's identity.
    expect(calls()).toBe(2);
    expect(forA).toEqual([hash]);
    expect(forB).toEqual([hash]);
    // The memo's single-owner-per-digest shape is unchanged and deliberate (see
    // the module doc): the later confirmation replaces the earlier, and the
    // displaced owner re-uploads once. That is a wasted request, which is the
    // fail-safe direction; being told about a partition you never wrote to is
    // not.
    expect(
      isDraftBlobConfirmed(HOST, hash, OWNER) ||
        isDraftBlobConfirmed(HOST, hash, "owner-b"),
    ).toBe(true);
  });

  it("a late acknowledgement after re-bootstrap is reported unconfirmed, not just unmemoized", async () => {
    // Pre-T5, there was no epoch at all: `uploadOneDraftBlob` recorded a
    // confirmation unconditionally on a successful response, so an ack that
    // arrives after `forgetConfirmedDraftBlobs` (a reconnect re-bootstrap)
    // would still be memoized - a host that may have silently dropped its
    // blob store would be trusted anyway. Without the epoch re-check this
    // test's second `putDraftBlobs` call issues NO request (the memo would
    // already claim the digest confirmed), which is the positive control
    // below.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { client, calls } = countingClient(async () => {
      await gate;
      return { ok: true };
    });

    const firstCall = putDraftBlobs(HOST, client, [hash], OWNER);
    // The upload is now in flight, parked on `gate`. Simulate a genuinely new
    // bootstrap (a reconnect re-bootstrap) landing while it is outstanding.
    forgetConfirmedDraftBlobs(HOST);
    releaseFirst();
    const first = await firstCall;

    // The closed session's acknowledgement is not accepted as proof that the
    // current connection's host blob store still has this digest.
    expect(first).toEqual([]);
    expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(false);

    // Positive control: without the epoch guard the confirmation WOULD have
    // been recorded, and this second call would issue zero further requests.
    const second = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(second).toEqual([hash]);
    expect(calls()).toBe(2);
  });

  it("a REFUSAL from a retired epoch does not re-mark an upgraded host (DRIVE RED)", async () => {
    // The mirror image of the acknowledgement fence one test up. A refusal is
    // a verdict about the host BUILD, and the re-bootstrap that moved the epoch
    // is the signal that the build may have changed - so a refusal from the
    // previous connection, landing after that reset, would undo the re-probe
    // with the very answer the re-probe existed to discard.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    let releaseFirst: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const request: HostRequester<HostRpcRegistry>["request"] = async (
      _method,
      _params,
    ) => {
      await gate;
      throw unsupportedError("drafts.putBlob");
    };
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const firstCall = putDraftBlobs(HOST, client, [hash], OWNER);
    // The reconnect re-bootstrap lands while the refusal is still on the wire.
    forgetConfirmedDraftBlobs(HOST);
    releaseFirst();
    expect(await firstCall).toEqual([]);

    // The host is NOT marked: this refusal describes a connection that has
    // already been replaced.
    expect(hostWithholdsDraftBlobs(HOST)).toBe(false);
  });

  it("a refusal on the CURRENT epoch still marks the host - positive control", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const request: HostRequester<HostRpcRegistry>["request"] = (
      _method,
      _params,
    ) => Promise.reject(unsupportedError("drafts.putBlob"));
    const client: DraftBlobClient = { request, requestWithOptions: request };

    expect(await putDraftBlobs(HOST, client, [hash], OWNER)).toEqual([]);
    expect(hostWithholdsDraftBlobs(HOST)).toBe(true);
  });

  it("a null-owner upload is acknowledged but NOT reported confirmed (DRIVE RED)", async () => {
    // `currentDraftBlobOwnerId()` can be null, and both coordinator paths pass
    // it straight through. With no identity there is nothing to memoize
    // against, so `isDraftBlobConfirmed` keeps answering false. The caller
    // must not receive a confirmation that has no owner identity.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    expect(await putDraftBlobs(HOST, client, [hash], null)).toEqual([]);
    expect(calls()).toBe(1);
    expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(false);
  });

  it("a readBlob refusal from a retired epoch does not re-mark an upgraded host (DRIVE RED)", async () => {
    // The READ path is as able to outlive its connection as the write path,
    // and its refusal is the same kind of verdict - about the host BUILD, which
    // is exactly what a re-bootstrap says may have changed.
    const hash = "ab".repeat(32);
    let releaseRead: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const request: HostRequester<HostRpcRegistry>["request"] = async (
      _method,
      _params,
    ) => {
      await gate;
      throw unsupportedError("drafts.readBlob");
    };
    const client: DraftBlobClient = { request, requestWithOptions: request };

    const reading = readDraftBlobsIntoLocalStore(HOST, client, [hash]);
    forgetConfirmedDraftBlobs(HOST);
    releaseRead();
    expect((await reading).size).toBe(0);

    expect(hostWithholdsDraftBlobs(HOST)).toBe(false);
  });

  it("a readBlob refusal on the CURRENT epoch still marks the host - positive control", async () => {
    const request: HostRequester<HostRpcRegistry>["request"] = (
      _method,
      _params,
    ) => Promise.reject(unsupportedError("drafts.readBlob"));
    const client: DraftBlobClient = { request, requestWithOptions: request };

    expect(
      (await readDraftBlobsIntoLocalStore(HOST, client, ["cd".repeat(32)]))
        .size,
    ).toBe(0);
    expect(hostWithholdsDraftBlobs(HOST)).toBe(true);
  });

  it("a confirmed digest is not re-sent", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const first = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(first).toEqual([hash]);
    expect(calls()).toBe(1);

    const second = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(second).toEqual([hash]);
    expect(calls()).toBe(1);
  });

  it("a different owner is not confirmed", async () => {
    // Pre-T5, there was no memo at all, so this was never at risk of a false
    // "confirmed" answer - every send re-uploaded regardless of owner, and
    // this test would still pass. What it actually pins is
    // `isDraftBlobConfirmed`'s per-owner equality check: confirming under B
    // must NOT make `putDraftBlobs` skip an upload it is asked to do under A.
    // Positive control below: a THIRD call, again under A, DOES skip -
    // proving A's own confirmation (not merely "no memo exists yet") is what
    // made the second call's upload necessary.
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const OWNER_B = "user-blobs-b";
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const underA = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(underA).toEqual([hash]);
    expect(calls()).toBe(1);

    const underB = await putDraftBlobs(HOST, client, [hash], OWNER_B);
    expect(underB).toEqual([hash]);
    expect(calls()).toBe(2);

    // The store is single-slot per (host, digest): confirming B is not
    // ADDITIVE with A's earlier confirmation, it REPLACES it - a re-upload
    // under A here is the fail-safe direction (one extra upload), never a
    // lost image. Positive control that this call's own confirmation is what
    // is being read: a FOURTH call, again under A, skips it.
    const underAAgain = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(underAAgain).toEqual([hash]);
    expect(calls()).toBe(3);

    const underAOnceMore = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(underAOnceMore).toEqual([hash]);
    expect(calls()).toBe(3);
  });

  it("forgetBlobUnsupportedHost clears confirmations too, and the unbridgeable set survives forgetConfirmedDraftBlobs but not forgetBlobUnsupportedHost", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const first = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(first).toEqual([hash]);
    markDraftBlobUnbridgeable(HOST, hash);
    expect(isDraftBlobUnbridgeable(HOST, hash)).toBe(true);

    // `forgetConfirmedDraftBlobs` drops the confirmation (re-upload needed)
    // but the unbridgeable verdict is a property of the host BUILD, not the
    // conversation, and must survive it.
    forgetConfirmedDraftBlobs(HOST);
    expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(false);
    expect(isDraftBlobUnbridgeable(HOST, hash)).toBe(true);
    const second = await putDraftBlobs(HOST, client, [hash], OWNER);
    expect(second).toEqual([hash]);
    expect(calls()).toBe(2);

    // `forgetBlobUnsupportedHost` is the host-upgraded signal: every cached
    // verdict is suspect, including the unbridgeable set, so it clears both.
    forgetBlobUnsupportedHost(HOST);
    expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(false);
    expect(isDraftBlobUnbridgeable(HOST, hash)).toBe(false);
  });

  // ─── Bounded concurrency, progress and the withheld-method fence ───

  it("uploads at most DRAFT_BLOB_UPLOAD_CONCURRENCY digests at once, and all of them", async () => {
    // Seven distinct images so at least one wave of the pool has to wait for
    // a slot: with 3 workers and 7 digests, a serial-in-disguise
    // implementation and a genuinely bounded-concurrent one both eventually
    // return all seven confirmed, so only watching how many requests are
    // OPEN AT ONCE (never resolving until we say so) tells them apart.
    const hashes: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      hashes.push(await putAndEnd(startImageWrite(), pngBytesTagged(index)));
    }
    const { client, releaseOpen, peakConcurrent, totalCalls } =
      deferredTrackingClient();

    const resultPromise = putDraftBlobs(HOST, client, hashes, OWNER);

    // Let every worker reach its request before any of them is released.
    // `getImageBytes` and `bytesToBase64Async` (FileReader) each cross a
    // macrotask, so the pool needs a few ticks to fill before it stabilises
    // at its cap.
    for (let index = 0; index < 20 && peakConcurrent() < 3; index += 1) {
      await tick();
    }
    expect(peakConcurrent()).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);

    // Drain the remaining waves: release whatever is open and let the next
    // wave's requests land, a fixed number of times that comfortably covers
    // every wave (3 workers, 7 digests, so at most 3 waves) plus slack for
    // the FileReader/IndexedDB hops between them. `putDraftBlobs` itself is
    // what is awaited below for the actual completion signal - this loop
    // only needs to keep unblocking it.
    for (let wave = 0; wave < 10; wave += 1) {
      releaseOpen();
      await tick();
    }

    const confirmed = await resultPromise;
    expect(totalCalls()).toBe(7);
    expect([...confirmed].sort()).toEqual([...hashes].sort());
    for (const hash of hashes) {
      expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(true);
    }
  });

  it("two overlapping calls on one host share ONE limit", async () => {
    // Two `putDraftBlobs` calls with DISJOINT digest sets, started
    // concurrently against the SAME host and the SAME tracked client.
    // Pre-gate, each call ran its own pool of DRAFT_BLOB_UPLOAD_CONCURRENCY
    // workers, so two overlapping calls could open six requests at once; the
    // shared per-host gate caps the total at three regardless of how many
    // callers are pulling from it.
    const firstBatch: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      firstBatch.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(150 + index)),
      );
    }
    const secondBatch: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      secondBatch.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(160 + index)),
      );
    }
    const { client, releaseOpen, peakConcurrent, totalCalls } =
      deferredTrackingClient();

    const firstCall = putDraftBlobs(HOST, client, firstBatch, OWNER);
    const secondCall = putDraftBlobs(HOST, client, secondBatch, OWNER);

    for (let index = 0; index < 20 && peakConcurrent() < 3; index += 1) {
      await tick();
    }
    // Never six: one host, one gate, regardless of how many callers are
    // pulling from it.
    expect(peakConcurrent()).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);
    expect(draftBlobUploadsInFlight(HOST)).toBe(3);

    for (let wave = 0; wave < 10; wave += 1) {
      releaseOpen();
      await tick();
    }

    const [firstConfirmed, secondConfirmed] = await Promise.all([
      firstCall,
      secondCall,
    ]);
    const allHashes = [...firstBatch, ...secondBatch];
    const allConfirmed = [...firstConfirmed, ...secondConfirmed];
    expect(totalCalls()).toBe(8);
    expect([...allConfirmed].sort()).toEqual([...allHashes].sort());
    for (const hash of allHashes) {
      expect(isDraftBlobConfirmed(HOST, hash, OWNER)).toBe(true);
    }
    expect(draftBlobUploadsInFlight(HOST)).toBe(0);
  });

  it("two hosts have independent gates", async () => {
    // Same shape as the overlapping-calls case above, but across two DISTINCT
    // hosts - the gate is keyed by host, so neither call's concurrency should
    // bleed into the other's budget.
    const HOST_2 = "host-blobs-2";
    const batchA: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      batchA.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(170 + index)),
      );
    }
    const batchB: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      batchB.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(180 + index)),
      );
    }
    const trackerA = deferredTrackingClient();
    const trackerB = deferredTrackingClient();

    const callA = putDraftBlobs(HOST, trackerA.client, batchA, OWNER);
    const callB = putDraftBlobs(HOST_2, trackerB.client, batchB, OWNER);

    for (
      let index = 0;
      index < 20 &&
      (trackerA.peakConcurrent() < 3 || trackerB.peakConcurrent() < 3);
      index += 1
    ) {
      await tick();
    }
    expect(trackerA.peakConcurrent()).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);
    expect(trackerB.peakConcurrent()).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);
    // Six in flight TOTAL across both hosts - three apiece, never sharing one
    // budget.
    expect(
      draftBlobUploadsInFlight(HOST) + draftBlobUploadsInFlight(HOST_2),
    ).toBe(6);

    for (let wave = 0; wave < 10; wave += 1) {
      trackerA.releaseOpen();
      trackerB.releaseOpen();
      await tick();
    }

    const [confirmedA, confirmedB] = await Promise.all([callA, callB]);
    expect(trackerA.totalCalls()).toBe(4);
    expect(trackerB.totalCalls()).toBe(4);
    expect([...confirmedA].sort()).toEqual([...batchA].sort());
    expect([...confirmedB].sort()).toEqual([...batchB].sort());
    expect(draftBlobUploadsInFlight(HOST)).toBe(0);
    expect(draftBlobUploadsInFlight(HOST_2)).toBe(0);
  });

  it("a slot released by a failing upload is handed to the next waiter", async () => {
    // Four digests, three workers: the FIRST request answered rejects with a
    // generic error (not E_HOST_UNSUPPORTED, so this is not the
    // withheld-method fence - the remaining digests are still sent). If the
    // gate's `finally` failed to release on this failure path, the fourth
    // digest would wait forever for a slot that never frees and this test
    // would hang rather than fail cleanly.
    const hashes: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      hashes.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(190 + index)),
      );
    }
    let calls = 0;
    const requestWithOptions = ((_method, _params) => {
      calls += 1;
      if (calls === 1) {
        return Promise.reject(new Error("boom - transient failure"));
      }
      return Promise.resolve({ ok: true as const });
    }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
    const request = (() =>
      Promise.reject(
        new Error(
          "a slot released by a failing upload: unexpected request() call",
        ),
      )) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions };

    const confirmed = await putDraftBlobs(HOST, client, hashes, OWNER);

    // Every digest was sent - the failing one, and the three the freed slot
    // let through afterward.
    expect(calls).toBe(4);
    expect(confirmed).toHaveLength(3);
    expect(draftBlobUploadsInFlight(HOST)).toBe(0);
  });

  it("reports progress once up front and once per settled digest, counting only what it sends", async () => {
    // One digest confirmed BEFORE this call, so it is a memo hit the call
    // never sends - and `total` must exclude it.
    const confirmedHash = await putAndEnd(
      startImageWrite(),
      pngBytesTagged(100),
    );
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );
    await putDraftBlobs(HOST, client, [confirmedHash], OWNER);
    expect(calls()).toBe(1);
    expect(isDraftBlobConfirmed(HOST, confirmedHash, OWNER)).toBe(true);

    const a = await putAndEnd(startImageWrite(), pngBytesTagged(101));
    const b = await putAndEnd(startImageWrite(), pngBytesTagged(102));
    const c = await putAndEnd(startImageWrite(), pngBytesTagged(103));

    const progress: DraftBlobUploadProgress[] = [];
    const confirmed = await putDraftBlobsWithProgress({
      hostId: HOST,
      client,
      hashes: [confirmedHash, a, b, c],
      ownerUserId: OWNER,
      onProgress: (update) => progress.push(update),
    });

    expect([...confirmed].sort()).toEqual([confirmedHash, a, b, c].sort());
    // Only the three PENDING digests are counted - the memo hit never sends.
    expect(progress.map((entry) => entry.completed)).toEqual([0, 1, 2, 3]);
    expect(progress.every((entry) => entry.total === 3)).toBe(true);
  });

  it("a duplicated digest is uploaded once and returned once", async () => {
    const a = await putAndEnd(startImageWrite(), pngBytesTagged(110));
    const b = await putAndEnd(startImageWrite(), pngBytesTagged(111));
    const { client, calls } = countingClient(() =>
      Promise.resolve({ ok: true }),
    );

    const confirmed = await putDraftBlobs(HOST, client, [a, a, b], OWNER);

    expect(calls()).toBe(2);
    expect(confirmed).toHaveLength(2);
    expect(new Set(confirmed)).toEqual(new Set([a, b]));
  });

  it("a host that withholds the method stops the remaining digests, even with workers in flight", async () => {
    // Six digests, three workers: the first request answered rejects as
    // "old host" and every later one WOULD succeed, so a version that only
    // stopped the worker that hit the refusal (rather than every worker,
    // checked before it pulls its next digest) would still send the other
    // five.
    const hashes: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      hashes.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(120 + index)),
      );
    }
    const { client, totalCalls } = firstCallUnsupportedClient();

    const confirmed = await putDraftBlobs(HOST, client, hashes, OWNER);

    // Only the first wave (at most the concurrency cap) was ever sent.
    expect(totalCalls()).toBeLessThanOrEqual(DRAFT_BLOB_UPLOAD_CONCURRENCY);
    expect(hostWithholdsDraftBlobs(HOST)).toBe(true);
    expect(confirmed.length).toBeLessThan(hashes.length);
  });

  it("a caller that waited for a slot and then finds the digest already up gives its slot back before joining", async () => {
    // A holds the whole gate with x, y and z. B and C both ask for w while
    // it is full, so both queue for a slot. x finishing hands its slot to B,
    // which starts w's flight; y finishing hands the next slot to C, which
    // now finds w already up. C must give that slot back before joining B's
    // flight: held through the join, one slow body would occupy two slots
    // while issuing one request.
    const x = await putAndEnd(startImageWrite(), pngBytesTagged(240));
    const y = await putAndEnd(startImageWrite(), pngBytesTagged(241));
    const z = await putAndEnd(startImageWrite(), pngBytesTagged(242));
    const w = await putAndEnd(startImageWrite(), pngBytesTagged(243));
    const { client, calls, resolveDigest, releaseAll } = digestGatingClient();

    const first = putDraftBlobs(HOST, client, [x, y, z], OWNER);
    for (let index = 0; index < 20 && calls() < 3; index += 1) {
      await tick();
    }
    expect(calls()).toBe(3);
    const second = putDraftBlobs(HOST, client, [w], OWNER);
    const third = putDraftBlobs(HOST, client, [w], OWNER);
    await tick();
    expect(calls()).toBe(3);

    resolveDigest(x);
    for (let index = 0; index < 20 && calls() < 4; index += 1) {
      await tick();
    }
    // B took x's slot and started w.
    expect(calls()).toBe(4);
    expect(draftBlobUploadsInFlight(HOST)).toBe(3);

    resolveDigest(y);
    for (let index = 0; index < 10; index += 1) {
      await tick();
    }
    // C took y's slot, found w up, and gave the slot back: only z and w
    // hold slots now, and C issued no request of its own.
    expect(draftBlobUploadsInFlight(HOST)).toBe(2);
    expect(calls()).toBe(4);

    releaseAll();
    expect([...(await first)].sort()).toEqual([x, y, z].sort());
    expect(await second).toEqual([w]);
    expect(await third).toEqual([w]);
    expect(calls()).toBe(4);
    expect(draftBlobUploadsInFlight(HOST)).toBe(0);
  });

  it("releases an expired queued upload so the next live attempt can take the slot", async () => {
    const first = await putAndEnd(startImageWrite(), pngBytesTagged(230));
    const second = await putAndEnd(startImageWrite(), pngBytesTagged(231));
    const third = await putAndEnd(startImageWrite(), pngBytesTagged(232));
    const expired = await putAndEnd(startImageWrite(), pngBytesTagged(233));
    const live = await putAndEnd(startImageWrite(), pngBytesTagged(234));
    const { client, calls, resolveDigest, releaseAll } = digestGatingClient();
    const attempt = new AbortController();
    const nextAttempt = new AbortController();
    try {
      const occupied = putDraftBlobs(
        HOST,
        client,
        [first, second, third],
        OWNER,
      );
      await vi.waitFor(() => expect(calls()).toBe(3));
      expect(draftBlobUploadsInFlight(HOST)).toBe(3);

      const queued = putDraftBlobsWithProgress({
        hostId: HOST,
        client,
        hashes: [expired],
        ownerUserId: OWNER,
        writeSignal: draftMirrorAttemptSignal(attempt.signal),
        onProgress: null,
      });
      expect(calls()).toBe(3);
      let queuedFinished = false;
      void queued.then(
        () => {
          queuedFinished = true;
        },
        () => {
          queuedFinished = true;
        },
      );
      attempt.abort();
      await vi.waitFor(() => expect(queuedFinished).toBe(true));
      expect(await queued).toEqual([]);
      expect(calls()).toBe(3);
      expect(draftBlobUploadsInFlight(HOST)).toBe(3);

      const next = putDraftBlobsWithProgress({
        hostId: HOST,
        client,
        hashes: [live],
        ownerUserId: OWNER,
        writeSignal: draftMirrorAttemptSignal(nextAttempt.signal),
        onProgress: null,
      });
      resolveDigest(first);
      await vi.waitFor(() => expect(calls()).toBe(4));
      expect(draftBlobUploadsInFlight(HOST)).toBe(3);
      expect(localReadMocks.getImageBytes).not.toHaveBeenCalledWith(expired);
      resolveDigest(live);
      resolveDigest(second);
      resolveDigest(third);
      expect(await next).toEqual([live]);
      expect([...(await occupied)].sort()).toEqual(
        [first, second, third].sort(),
      );
      expect(calls()).toBe(4);
      expect(draftBlobUploadsInFlight(HOST)).toBe(0);
    } finally {
      attempt.abort();
      nextAttempt.abort();
      releaseAll();
    }
  });

  it("a caller joining a flight that holds the gate's last slots neither takes a slot nor re-uploads the digest once the flight lands", async () => {
    // Call A fills the gate with three distinct digests. Call B asks for one
    // of them while they are up: it must JOIN that flight - not queue for a
    // slot behind the flight, which would release only when the flight's
    // cleanup has already forgotten the in-flight entry, so the waiter would
    // then start a second multi-megabyte upload of a digest the memo now
    // holds. Under the fix B issues no request of its own, ever.
    const x = await putAndEnd(startImageWrite(), pngBytesTagged(230));
    const y = await putAndEnd(startImageWrite(), pngBytesTagged(231));
    const z = await putAndEnd(startImageWrite(), pngBytesTagged(232));
    const { client, releaseOpen, peakConcurrent, totalCalls } =
      deferredTrackingClient();

    const first = putDraftBlobs(HOST, client, [x, y, z], OWNER);
    for (let index = 0; index < 20 && peakConcurrent() < 3; index += 1) {
      await tick();
    }
    expect(draftBlobUploadsInFlight(HOST)).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);

    const second = putDraftBlobs(HOST, client, [x], OWNER);
    await tick();
    // Joining charged nothing: the gate still holds exactly the three flights.
    expect(draftBlobUploadsInFlight(HOST)).toBe(DRAFT_BLOB_UPLOAD_CONCURRENCY);

    for (let wave = 0; wave < 10; wave += 1) {
      releaseOpen();
      await tick();
    }
    expect([...(await first)].sort()).toEqual([x, y, z].sort());
    expect(await second).toEqual([x]);
    // Three requests in total: B's answer came from A's flight.
    expect(totalCalls()).toBe(3);
    expect(draftBlobUploadsInFlight(HOST)).toBe(0);
  });

  it("returns at the capability verdict without waiting for a delayed sibling", async () => {
    // Three distinct digests, one host: the FIRST request answered rejects as
    // "old host" and the other two are parked on a promise this test controls,
    // never resolving until `release()` is called. `putDraftBlobsWithProgress`
    // must return at the capability verdict - it must not await the two
    // siblings already on the wire, and nothing they settle after it returns
    // may reach `confirmed` or the progress listener.
    const hashes: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      hashes.push(
        await putAndEnd(startImageWrite(), pngBytesTagged(210 + index)),
      );
    }
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The refusal is held until BOTH siblings have entered their requests:
    // each digest acquires its slot before its bytes are read and encoded,
    // so a refusal thrown on entry could land while the siblings still hold
    // slots but have not reached `requestWithOptions` - and the "still on the
    // wire" assertions below would then be about encodes, not requests.
    let refuse: () => void = () => undefined;
    const firstRefusal = new Promise<never>((_resolve, reject) => {
      refuse = () => {
        reject(unsupportedError("drafts.putBlob"));
      };
    });
    const requestWithOptions = (async (_method, _params) => {
      calls += 1;
      if (calls === 1) {
        await firstRefusal;
      }
      await gate;
      return { ok: true as const };
    }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
    const request = (() =>
      Promise.reject(
        new Error(
          "returns at the capability verdict: unexpected request() call",
        ),
      )) as HostRequester<HostRpcRegistry>["request"];
    const client: DraftBlobClient = { request, requestWithOptions };

    const progress: DraftBlobUploadProgress[] = [];
    let resolved: ReadonlyArray<string> | null = null;
    void putDraftBlobsWithProgress({
      hostId: HOST,
      client,
      hashes,
      ownerUserId: OWNER,
      onProgress: (update) => progress.push(update),
    }).then((value) => {
      resolved = value;
    });

    await vi.waitFor(() => {
      expect(calls).toBe(3);
    });
    refuse();

    // Bounded on the call actually resolving - a regression that awaits the
    // hanging siblings would leave `resolved` null forever and this times out
    // instead of silently passing.
    await vi.waitFor(() => {
      if (resolved === null) throw new Error("not yet resolved");
    });

    expect(resolved).toEqual([]);
    expect(hostWithholdsDraftBlobs(HOST)).toBe(true);
    // The two siblings are still on the wire, holding their slots - the call
    // returned WITHOUT waiting for them.
    expect(draftBlobUploadsInFlight(HOST)).toBeGreaterThan(0);
    const progressCountAtResolution = progress.length;

    release();
    await vi.waitFor(() => {
      expect(draftBlobUploadsInFlight(HOST)).toBe(0);
    });
    // Nothing the siblings settled after the call returned was reported to the
    // progress listener.
    expect(progress.length).toBe(progressCountAtResolution);
  });

  it("a refusal observed by one call releases every other call waiting on the same host", async () => {
    // Call A carries two digests, call B a distinct third - three digests
    // total, so every one of them fits in the per-host gate (cap 3) at once
    // and nothing here is gated on waiting for a slot. The client parks
    // EVERY request until told to settle a specific one, so the refusal can
    // be delivered to exactly B's digest while A's two requests never answer
    // at all. The verdict is the HOST's: `putDraftBlobsWithProgress` must
    // still resolve A, because every call registered on that host's verdict
    // wakes, not only the call whose own request was the one refused.
    const a1 = await putAndEnd(startImageWrite(), pngBytesTagged(240));
    const a2 = await putAndEnd(startImageWrite(), pngBytesTagged(241));
    const b1 = await putAndEnd(startImageWrite(), pngBytesTagged(242));
    const gating = digestGatingClient();

    const progressA: DraftBlobUploadProgress[] = [];
    let resolvedA: ReadonlyArray<string> | null = null;
    void putDraftBlobsWithProgress({
      hostId: HOST,
      client: gating.client,
      hashes: [a1, a2],
      ownerUserId: OWNER,
      onProgress: (update) => progressA.push(update),
    }).then((value) => {
      resolvedA = value;
    });

    let resolvedB: ReadonlyArray<string> | null = null;
    void putDraftBlobs(HOST, gating.client, [b1], OWNER).then((value) => {
      resolvedB = value;
    });

    await vi.waitFor(() => {
      expect(gating.calls()).toBe(3);
    });

    // Negative control: before the refusal is delivered, neither call has
    // resolved - proves what unblocks A below is the broadcast, not a timer
    // or a coincidence of the fan-out's own shape.
    for (let index = 0; index < 5; index += 1) await tick();
    expect(resolvedA).toBeNull();
    expect(resolvedB).toBeNull();

    // Refuse only B's request. A's two requests stay parked forever - they
    // are released only at the very end, and by then A must already have
    // resolved.
    gating.rejectDigest(b1, unsupportedError("drafts.putBlob"));

    await vi.waitFor(() => {
      expect(resolvedA).not.toBeNull();
      expect(resolvedB).not.toBeNull();
    });
    // The broadcast: A resolves to no confirmations at all, though neither of
    // ITS requests ever answered.
    expect(resolvedA).toEqual([]);
    expect(resolvedB).toEqual([]);
    expect(hostWithholdsDraftBlobs(HOST)).toBe(true);
    const progressCountAtResolution = progressA.length;

    // A's own two requests are still on the wire, holding their slots - it
    // returned WITHOUT waiting for them.
    expect(draftBlobUploadsInFlight(HOST)).toBeGreaterThan(0);

    gating.releaseAll();
    await vi.waitFor(() => {
      expect(draftBlobUploadsInFlight(HOST)).toBe(0);
    });

    // Nothing the released siblings settled after A had already resolved
    // reached its progress listener.
    expect(progressA.length).toBe(progressCountAtResolution);
  });

  // ─── F7: no detached unhandled rejection ────────────────────────────────

  it("F7 (11): a rejecting local byte reader never escapes as a detached unhandled rejection", async () => {
    const capture = captureUnhandledRejections();
    try {
      // Positive control FIRST: prove this listener actually catches a real
      // one, so the empty-array assertion below means something.
      void Promise.reject(new Error("control"));
      await drainRejections();
      expect(capture.seen).toHaveLength(1);
      capture.seen.length = 0;

      const hash = await putAndEnd(startImageWrite(), pngBytes());
      localReadMocks.getImageBytes.mockRejectedValue(
        new Error("IndexedDB unavailable"),
      );
      const { client, calls } = countingClient(() =>
        Promise.resolve({ ok: true }),
      );

      const result = await putDraftBlobs(HOST, client, [hash], OWNER);
      // The rejection is contained to `false`, per digest - never surfaces as
      // a thrown/rejected `putDraftBlobs`.
      expect(result).toEqual([]);
      // And the host is never even asked: the local read failed before the
      // request would have been built.
      expect(calls()).toBe(0);

      await drainRejections();
      expect(capture.seen).toEqual([]);
    } finally {
      capture.stop();
    }
  });
});

/**
 * PORTED with the keyed dispatch. Every OTHER fake
 * in this file answers both members identically - which is what keeps those
 * cases about digests, retries and epochs - so none of them can observe WHICH
 * member a dispatch used. That observation lives here and nowhere else.
 * `drafts.putBlob` now rides
 * `requestWithOptions` (digest key + the extended budget) while the read path
 * still uses `request`, and a rejection alone proves nothing: both loops in
 * `draft-blob-transport.ts` catch a non-capability error and return the
 * accumulated result, so an empty result is the same observation whether the
 * intended member answered `ok: false` or the other member threw. Recording the
 * member is what makes a dispatch that moved to the other one fail on the log
 * rather than on an empty result.
 */
type RecordedMember = "request" | "requestWithOptions";

type RecordedCall = {
  readonly member: RecordedMember;
  readonly method: string;
  readonly params: unknown;
  readonly options: HostRequestDispatchOptions | undefined;
};

function recordingClient(
  respond: (method: string, params: unknown) => Promise<unknown>,
): { client: DraftBlobClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const request = ((method, params) => {
    calls.push({ member: "request", method, params, options: undefined });
    return respond(method, params);
  }) as HostRequester<HostRpcRegistry>["request"];
  const requestWithOptions = ((method, params, options) => {
    calls.push({ member: "requestWithOptions", method, params, options });
    return respond(method, params);
  }) as HostRequester<HostRpcRegistry>["requestWithOptions"];
  return { client: { request, requestWithOptions }, calls };
}

function putBlobDispatchOptions(sha256: string): HostRequestDispatchOptions {
  return {
    idempotencyKey: sha256,
    responseTimeoutMs: DRAFT_BLOB_PUT_RESPONSE_TIMEOUT_MS,
    requiredHostMethodVersion: null,
    ...draftMirrorRequestLifetime(draftMirrorWriteSignal()),
  };
}

describe("draft blob transport: dispatch shape and positive controls", () => {
  // The positive control for `digest-mismatch skips the hash`. Without it that
  // case asserts "not confirmed" with nothing in the suite proving confirmation
  // is reachable at all - a wiring fault that broke every put would read green.
  it("an ok putBlob confirms the hash, through the KEYED member", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = recordingClient(() =>
      Promise.resolve({ ok: true as const }),
    );
    const info = vi.spyOn(appLogger, "info");
    onTestFinished(() => info.mockRestore());

    const confirmed = await putDraftBlobs(HOST, client, [hash], OWNER);

    expect(confirmed).toEqual([hash]);
    const stored = info.mock.calls.find(
      ([message]) => message === "[draft-blobs] putBlob stored",
    );
    expect(
      z
        .strictObject({
          sha256: z.literal(hash),
          bytes: z.literal(pngBytes().byteLength),
          readMs: z.number(),
          encodeMs: z.number(),
          putMs: z.number(),
        })
        .safeParse(stored?.[1]).error,
    ).toBeUndefined();
    expect(calls).toEqual([
      {
        member: "requestWithOptions",
        method: "drafts.putBlob",
        params: { sha256: hash, bytesBase64: bytesToBase64(pngBytes()) },
        options: putBlobDispatchOptions(hash),
      },
    ]);
  });

  // A retried put with no idempotency key is a duplicate upload the host cannot
  // recognise. The memo and the in-flight join cover the CLIENT's repeats; they
  // say nothing about a TRANSPORT replay of one dispatch.
  it("putBlob never falls back to the unbudgeted request member", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = recordingClient(() =>
      Promise.resolve({ ok: true as const }),
    );

    await putDraftBlobs(HOST, client, [hash], OWNER);

    expect(calls.length).toBeGreaterThan(0);
    expect(
      calls.every(
        (call) =>
          call.method !== "drafts.putBlob" ||
          call.member === "requestWithOptions",
      ),
    ).toBe(true);
  });

  // The positive control for `readBlob missing collapses to no local bytes`,
  // and deliberately `…ForRecovery` rather than `…IntoLocalStore`: the latter
  // installs through `LandingImageRestore.putAtHash`, which re-hashes and refuses a
  // mismatch, so a positive there needs the real digest of the served bytes -
  // and learning it via `LandingImageWrite.put` would seed the local store and short-circuit
  // the RPC this case exists to observe. The two share `readDraftBlobs`
  // entirely; what is left uncovered is the store gate, which is
  // `landing-image-store`'s own invariant.
  it("an ok readBlob yields the decoded bytes, through the PLAIN member", async () => {
    const sha256 = "ab".repeat(32);
    const { client, calls } = recordingClient(() =>
      Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(pngBytes()),
      }),
    );

    const images = await readDraftBlobsForRecovery(HOST, client, [sha256]);

    expect(calls).toEqual([
      {
        member: "request",
        method: "drafts.readBlob",
        params: { sha256 },
        options: undefined,
      },
    ]);
    expect(images.size).toBe(1);
    expect(Array.from(images.get(sha256)?.bytes ?? [])).toEqual(
      Array.from(pngBytes()),
    );
  });

  // Upstream pins the OWNER dimension of the join (`two owners do not share one
  // upload flight`) and the digest join itself, but never the HOST dimension -
  // and host is the OUTER key of `inFlightBlobUploads`.
  it("negative control: the same hash on DIFFERENT hosts is two bodies", async () => {
    const hash = await putAndEnd(startImageWrite(), pngBytes());
    const { client, calls } = recordingClient(() =>
      Promise.resolve({ ok: true as const }),
    );

    await Promise.all([
      putDraftBlobs("host-a", client, [hash], OWNER),
      putDraftBlobs("host-b", client, [hash], OWNER),
    ]);

    const puts = calls.filter((call) => call.method === "drafts.putBlob");
    expect(puts).toHaveLength(2);
  });
});

describe("whole ordinary draft blob reads", () => {
  it("rejects a complete batch when any crop is corrupt or missing", async () => {
    signedInAs("whole-read-owner");
    const validBytes = pngBytesTagged(11);
    const corruptBytes = pngBytesTagged(12);
    const validHash = await sha256HexOfBytes(validBytes);
    const requestedCorruptHash = await sha256HexOfBytes(pngBytesTagged(13));
    const controller = new AbortController();
    const corruptPeer = recordingClient((method, params) => {
      expect(method).toBe("drafts.readBlob");
      const { sha256 } = params as { readonly sha256: string };
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(
          sha256 === validHash ? validBytes : corruptBytes,
        ),
      });
    });

    expect(
      await readWholeDraftBlobs({
        client: corruptPeer.client,
        hashes: [validHash, requestedCorruptHash],
        signal: controller.signal,
      }),
    ).toBeNull();

    const missingHash = "5".repeat(64);
    const missingPeer = recordingClient((_method, params) => {
      const { sha256 } = params as { readonly sha256: string };
      return Promise.resolve(
        sha256 === validHash
          ? { ok: true as const, bytesBase64: bytesToBase64(validBytes) }
          : { ok: false as const, reason: "missing" },
      );
    });
    expect(
      await readWholeDraftBlobs({
        client: missingPeer.client,
        hashes: [validHash, missingHash],
        signal: controller.signal,
      }),
    ).toBeNull();
  });

  it("returns a verified batch from the currently authorized peer", async () => {
    signedInAs("whole-read-owner");
    const firstBytes = pngBytesTagged(21);
    const secondBytes = pngBytesTagged(22);
    const firstHash = await sha256HexOfBytes(firstBytes);
    const secondHash = await sha256HexOfBytes(secondBytes);
    const peer = recordingClient((_method, params) => {
      const { sha256 } = params as { readonly sha256: string };
      const bytes = sha256 === firstHash ? firstBytes : secondBytes;
      return Promise.resolve({
        ok: true as const,
        bytesBase64: bytesToBase64(bytes),
      });
    });

    const images = await readWholeDraftBlobs({
      client: peer.client,
      hashes: [firstHash, secondHash],
      signal: new AbortController().signal,
    });

    expect(images?.get(firstHash)).toEqual({
      bytes: firstBytes,
      mimeType: "image/png",
    });
    expect(images?.get(secondHash)).toEqual({
      bytes: secondBytes,
      mimeType: "image/png",
    });
    expect(peer.calls.map((call) => call.method)).toEqual([
      "drafts.readBlob",
      "drafts.readBlob",
    ]);
    expect(
      peer.calls.every((call) => call.member === "requestWithOptions"),
    ).toBe(true);
  });

  it("does not expose an in-flight reply after its peer is aborted", async () => {
    signedInAs("whole-read-owner");
    const bytes = pngBytesTagged(31);
    const hash = await sha256HexOfBytes(bytes);
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseReply: () => void = () => undefined;
    const replyGate = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    const peer = recordingClient(async () => {
      markStarted();
      await replyGate;
      return { ok: true as const, bytesBase64: bytesToBase64(bytes) };
    });
    const controller = new AbortController();
    const pending = readWholeDraftBlobs({
      client: peer.client,
      hashes: [hash],
      signal: controller.signal,
    });

    await started;
    controller.abort();
    releaseReply();
    expect(await pending).toBeNull();
  });
});

it("does not upload a queued draft image whose local read completes after Clear", async () => {
  const main = await DesktopStateTestMain.create();
  try {
    await openDesktopPreferences(main.bridge);
    const bytes = pngBytes();
    const hash = await sha256HexOfBytes(bytes);
    signedInAs("owner");
    const started = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Uint8Array>();
    localReadMocks.getImageBytes.mockImplementationOnce(() => {
      started.resolve();
      return reply.promise;
    });
    const counted = countingClient(() => Promise.resolve({ ok: true }));
    const upload = putDraftBlobs("host-clear", counted.client, [hash], "owner");
    await started.promise;
    await main.service.clear({ requestId: "sibling-clear" });
    expect(await upload).toEqual([]);
    expect(counted.calls()).toBe(0);
    localReadMocks.getImageBytes.mockResolvedValueOnce(bytes);
    expect(
      await putDraftBlobs("host-clear", counted.client, [hash], "owner"),
    ).toEqual([hash]);
    reply.resolve(bytes);
    expect(counted.calls()).toBe(1);
  } finally {
    await main.close();
  }
});
