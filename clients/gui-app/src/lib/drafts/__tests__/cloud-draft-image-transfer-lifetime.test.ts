/**
 * The TRANSFER (`transferFor`) must outlive any one caller's
 * bounded wait, and the caller's bound must cover the whole transfer,
 * verification and write-back included.
 *
 * A caller timeout used to end the whole flight - `inFlightByHash` was
 * deleted, an eager worker took another pool slot while the original
 * download was still on the wire, and a late successful reply was never
 * decoded or stored. `transferFor` now owns a flight that lives until the
 * work settles; `awaitTransferBounded` is only the caller's bounded VIEW of
 * it.
 *
 * The old timer was cleared once `request()` answered, so digest
 * verification and the IndexedDB write-back ran outside any deadline - a
 * stalled write-back held a caller open forever. The caller's bound now
 * covers the whole transfer.
 *
 * Write-back cases root their hashes with a live landing row (an extra root
 * source), so a verified reply is admitted to the partition. An
 * unrooted reply stays ephemeral and never reaches that write; that contract
 * is covered in `cloud-draft-image-recovery.test.ts`.
 *
 * `LandingImageRestore.putAtHash` is mocked module-wide so the write-back cases can stall it,
 * but delegates to the REAL implementation by default (captured from
 * `importOriginal`) so the transfer-lifetime cases still exercise genuine digest
 * verification and an actual IndexedDB write - only the two write-back cases swap in
 * a controlled implementation, and restore it afterward.
 *
 * Fake timers are scoped to `["setTimeout", "clearTimeout"]` only - a bare
 * `vi.useFakeTimers()` also fakes `setImmediate`/`queueMicrotask` and stalls
 * the fake IndexedDB the store writes through, which reads as a hang, not a
 * failure. Timers are never advanced before the work they bound has actually
 * been entered (a recorded call).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";

import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  registerExtraImageRootSource,
  resetLandingImageBudgetReservationsForTesting,
} from "@/lib/composer/landing-image-budget";
import { getImageBytes } from "@/lib/composer/landing-image-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  claimCloudDraftTurn,
  endCloudDraftReadScope,
  resetCloudDraftReadAdmissionForTests,
  setCloudDraftActiveDraftReader,
  waitCloudDraftTurn,
  type CloudDraftTurn,
  type CloudDraftTurnInput,
} from "@/lib/drafts/cloud-draft-read-admission";
import {
  recordCloudDraftImageSources,
  readCloudDraftImageBytes,
  recoverCloudDraftImages,
  resetCloudDraftImageRecoveryForTests,
} from "@/lib/drafts/cloud-draft-image-recovery";
import type { DraftBlobClient } from "@/lib/drafts/draft-blob-transport";
import type { ImageBytes } from "@/lib/attachments/image-bytes";

type PutAtHash = (hash: string, bytes: ImageBytes) => Promise<boolean>;

const putState = vi.hoisted(() => ({
  impl: null as PutAtHash | null,
  ends: 0,
}));

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  // Default to the REAL implementation so every test not deliberately
  // overriding it still gets genuine digest verification and a real write.
  putState.impl = (hash, bytes) => {
    const restore = actual.startImageRestore();
    return restore.putAtHash(hash, bytes).finally(() => {
      restore.end();
    });
  };
  return {
    ...actual,
    startImageRestore: () => ({
      putAtHash: (hash: string, bytes: ImageBytes) => {
        const impl = putState.impl;
        if (impl === null) throw new Error("putAtHash impl unset");
        return impl(hash, bytes);
      },
      end: () => {
        putState.ends += 1;
      },
    }),
  };
});

const liveLandingImageRoots = new Set<string>();
registerExtraImageRootSource({
  hashes: () => [...liveLandingImageRoots],
});

function rootLandingImages(...hashes: string[]): void {
  for (const hash of hashes) liveLandingImageRoots.add(hash);
}

/** The caller's own wait, mirrored from `cloud-draft-image-recovery.ts`. */
const CALLER_READ_TIMEOUT_MS = 10_000;

/** The transfer's own cap, mirrored from `cloud-draft-image-recovery.ts`. */
const TRANSFER_CAP_MS = 60_000;

/**
 * The account every fixture identity below belongs to. The signed-in fixture
 * and the recorded sources have to name the SAME owner: a cloud source carries
 * the identity it was minted under and is not spendable under another.
 */
const OWNER = "user-1";

const IDENTITY: CloudChatIdentity = {
  taskId: "scp_1",
  chatId: "draft-1",
  ownerUserId: OWNER,
};

type FakeRequest = HostRequester<HostRpcRegistry>["request"];
type FakeHandler = (method: string, params: unknown) => unknown;

interface RecordedCall {
  readonly method: string;
  readonly params: unknown;
}

function recordingClient(handle: FakeHandler): {
  readonly client: DraftBlobClient;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const request = ((method: string, params: unknown) => {
    calls.push({ method, params });
    return handle(method, params);
  }) as FakeRequest;
  return { client: { request, requestWithOptions: request }, calls };
}

async function sha256HexOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function toBase64(bytes: Uint8Array<ArrayBuffer>): string {
  return btoa(String.fromCharCode(...bytes));
}

// Never shared with any other suite's byte content - the landing-image-store
// session cache survives `installFreshIndexedDb()`, so a repeated byte
// pattern could silently hit a stale entry.
let uniqueByteSeed = 200_000;

function uniqueBytes(length: number): Uint8Array<ArrayBuffer> {
  uniqueByteSeed += 1;
  const seed = uniqueByteSeed;
  return new Uint8Array(
    Array.from({ length }, (_unused, index) => (seed * 13 + index * 5) % 256),
  );
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Drains pending work under fake timers: the fake IndexedDB the store reads
 * and writes through settles its requests on a zero-delay timer, not a bare
 * microtask, so a plain microtask flush never lets `readLocalImageBytes` or a
 * write-back actually complete while `["setTimeout", "clearTimeout"]` are
 * faked. `advanceTimersByTimeAsync` flushes microtasks between each 0ms
 * tick, which is what lets IndexedDB's own chain of callbacks run.
 */
async function flushFakeTimers(times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

/** Same drain, for the stretches where real timers are in effect. */
async function flushRealTimers(times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

beforeEach(() => {
  putState.ends = 0;
  installFreshIndexedDb();
  liveLandingImageRoots.clear();
  useAuthStore.setState({
    status: "signed-in",
    // The store guarantees non-null `contextMetadata` in every signed-in
    // state, and the owner id in it is what scopes a cloud source: a record
    // minted under one account is not spendable under another. A bare
    // `{ status: "signed-in" }` is a state production cannot produce, and it
    // made every source here look like another account's.
    contextMetadata: { userId: OWNER, username: OWNER },
  });
});

afterEach(() => {
  vi.useRealTimers();
  resetCloudDraftImageRecoveryForTests();
  resetCloudDraftReadAdmissionForTests();
  setCloudDraftActiveDraftReader(() => null);
  // A stalled write-back never reaches its `finally`, so its reservation
  // would otherwise outlive the case.
  resetLandingImageBudgetReservationsForTesting();
  liveLandingImageRoots.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function backgroundTurn(chatId: string): CloudDraftTurnInput {
  return {
    chatId,
    identityKey: chatId,
    headSha256: "head",
    isFocused: undefined,
    isCurrent: () => true,
  };
}

function holdAdmissionSlots(): CloudDraftTurn[] {
  return Array.from({ length: 4 }, (_, index) => {
    const turn = claimCloudDraftTurn(backgroundTurn(`holder-${index}`));
    if (turn === null || turn.status !== "go") {
      throw new Error("slot unavailable");
    }
    return turn;
  });
}

describe("cloud-draft-image-recovery - transfer lifetime (F2)", () => {
  it("does not prioritize an abandoned image merely because its source draft is active", async () => {
    const oldBytes = uniqueBytes(11);
    const newBytes = uniqueBytes(12);
    const oldHash = await sha256HexOf(oldBytes);
    const newHash = await sha256HexOf(newBytes);
    const oldGate = deferred<void>();
    const newGate = deferred<void>();
    const { client, calls } = recordingClient((_method, params) => {
      const { ref } = params as { ref: { sha256: string } };
      const bytes = ref.sha256 === oldHash ? oldBytes : newBytes;
      const gate = ref.sha256 === oldHash ? oldGate : newGate;
      return gate.promise.then(() => ({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      }));
    });
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [oldHash, newHash],
    });
    setCloudDraftActiveDraftReader(() => IDENTITY.chatId);
    const held = holdAdmissionSlots();
    const controller = new AbortController();
    const abandoned = readCloudDraftImageBytes(oldHash, controller.signal);
    controller.abort();
    await expect(abandoned).resolves.toBeNull();
    const visible = readCloudDraftImageBytes(newHash, undefined);
    const firstTurn = held.at(0);
    if (firstTurn === undefined) throw new Error("missing first slot");
    firstTurn.release();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.params).toMatchObject({ ref: { sha256: newHash } });
    newGate.resolve();
    await expect(visible).resolves.toEqual(newBytes);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]?.params).toMatchObject({ ref: { sha256: oldHash } });
    const joined = readCloudDraftImageBytes(oldHash, undefined);
    expect(calls).toHaveLength(2);
    oldGate.resolve();
    await expect(joined).resolves.toEqual(oldBytes);
    expect(calls).toHaveLength(2);
    for (const turn of held) turn.release();
  });

  it("keeps a new scope's same-hash flight when an old flight finishes late", async () => {
    const bytes = uniqueBytes(10);
    const hash = await sha256HexOf(bytes);
    rootLandingImages(hash);
    const oldGate = deferred<void>();
    const newGate = deferred<void>();
    const { client, calls } = recordingClient(() => {
      const gate = calls.length === 1 ? oldGate : newGate;
      return gate.promise.then(() => ({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      }));
    });
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });

    const oldRead = readCloudDraftImageBytes(hash, undefined);
    expect(calls).toHaveLength(1);
    endCloudDraftReadScope();
    await expect(oldRead).resolves.toBeNull();
    const newRead = readCloudDraftImageBytes(hash, undefined);
    expect(calls).toHaveLength(2);

    const endsBeforeOldReply = putState.ends;
    oldGate.resolve();
    await vi.waitFor(() => expect(putState.ends).toBe(endsBeforeOldReply + 1));
    expect(await getImageBytes(hash)).toBeUndefined();
    const joined = readCloudDraftImageBytes(hash, undefined);
    expect(calls).toHaveLength(2);
    newGate.resolve();
    await expect(newRead).resolves.toEqual(bytes);
    await expect(joined).resolves.toEqual(bytes);
    expect(await getImageBytes(hash)).toEqual(bytes);
    expect(calls).toHaveLength(2);
  });

  it("keeps a queued image foreground while a second waiter survives an abort", async () => {
    const bytes = uniqueBytes(7);
    const hash = await sha256HexOf(bytes);
    const gate = deferred<void>();
    const { client, calls } = recordingClient(() =>
      gate.promise.then(() => ({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      })),
    );
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });
    const held = holdAdmissionSlots();
    const background = waitCloudDraftTurn(backgroundTurn("background"));
    const controller = new AbortController();
    const first = readCloudDraftImageBytes(hash, controller.signal);
    const second = readCloudDraftImageBytes(hash, undefined);
    controller.abort();
    await expect(first).resolves.toBeNull();
    const firstTurn = held.at(0);
    if (firstTurn === undefined) throw new Error("missing first slot");
    firstTurn.release();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    gate.resolve();
    await expect(second).resolves.toEqual(bytes);
    const next = await background;
    expect(next.status).toBe("go");
    if (next.status === "go") next.release();
    for (const turn of held) turn.release();
    expect(calls).toHaveLength(1);
  });

  it("keeps a joined transfer foreground until its last staggered waiter times out", async () => {
    const bytes = uniqueBytes(8);
    const hash = await sha256HexOf(bytes);
    const gate = deferred<void>();
    const { client, calls } = recordingClient(() =>
      gate.promise.then(() => ({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      })),
    );
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });
    const held = holdAdmissionSlots();
    const background = waitCloudDraftTurn(backgroundTurn("background"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = readCloudDraftImageBytes(hash, undefined);
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS / 2);
    const second = readCloudDraftImageBytes(hash, undefined);
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS / 2);
    await expect(first).resolves.toBeNull();
    const firstTurn = held.at(0);
    if (firstTurn === undefined) throw new Error("missing first slot");
    firstTurn.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    gate.resolve();
    await expect(second).resolves.toEqual(bytes);
    const next = await background;
    expect(next.status).toBe("go");
    if (next.status === "go") next.release();
    for (const turn of held) turn.release();
  });

  it("lets older background work proceed after all queued image waiters time out", async () => {
    const bytes = uniqueBytes(9);
    const hash = await sha256HexOf(bytes);
    const { client, calls } = recordingClient(() =>
      Promise.resolve({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      }),
    );
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });
    const held = holdAdmissionSlots();
    const background = waitCloudDraftTurn(backgroundTurn("background"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = readCloudDraftImageBytes(hash, undefined);
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS / 2);
    const second = readCloudDraftImageBytes(hash, undefined);
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS);
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    const firstTurn = held.at(0);
    if (firstTurn === undefined) throw new Error("missing first slot");
    firstTurn.release();
    const next = await background;
    expect(next.status).toBe("go");
    expect(calls).toHaveLength(0);
    if (next.status === "go") next.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    const joined = readCloudDraftImageBytes(hash, undefined);
    await expect(joined).resolves.toEqual(bytes);
    for (const turn of held) turn.release();
  });

  it("bounds concurrent transfers to 4 and never frees a slot at the caller's 10s mark - all 8 land once released", async () => {
    const fixtures = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const bytes = uniqueBytes(4);
        const hash = await sha256HexOf(bytes);
        return { bytes, hash };
      }),
    );
    rootLandingImages(...fixtures.map((f) => f.hash));
    const gates = new Map<string, Deferred<void>>();
    for (const { hash } of fixtures) gates.set(hash, deferred<void>());

    let inFlight = 0;
    let maxInFlight = 0;
    const requestedHashes: string[] = [];
    const { client } = recordingClient((_method, params) => {
      const { ref } = params as { ref: { sha256: string } };
      requestedHashes.push(ref.sha256);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const gate = gates.get(ref.sha256);
      const fixture = fixtures.find((f) => f.hash === ref.sha256);
      if (gate === undefined || fixture === undefined) {
        throw new Error("unexpected hash");
      }
      return gate.promise.then(() => {
        inFlight -= 1;
        return {
          outcome: {
            status: "ok" as const,
            bytesBase64: toBase64(fixture.bytes),
            byteLength: fixture.bytes.byteLength,
          },
        };
      });
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const resultPromise = recoverCloudDraftImages({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: fixtures.map((f) => f.hash),
    });

    // Let the four eager workers each reach their own RPC call.
    await flushFakeTimers(5);
    expect(requestedHashes).toHaveLength(4);
    expect(maxInFlight).toBe(4);

    // Cross the caller's own 10s bound. Under the old design this was also
    // the bound on the TRANSFER, so the flight would have been abandoned
    // here and a fifth/sixth request dispatched while the first four were
    // still (deliberately) held open. Under the fix, nothing changes: the
    // eager pass never asked for a bounded view in the first place.
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS + 1);
    expect(requestedHashes).toHaveLength(4);
    expect(maxInFlight).toBe(4);

    // Release the first batch and let the pool advance to the rest.
    vi.useRealTimers();
    for (const { hash } of fixtures.slice(0, 4)) {
      gates.get(hash)?.resolve();
    }
    await flushRealTimers(5);
    for (const { hash } of fixtures.slice(4)) {
      gates.get(hash)?.resolve();
    }

    const recovered = await resultPromise;

    expect(requestedHashes.sort()).toEqual(fixtures.map((f) => f.hash).sort());
    for (const { hash, bytes } of fixtures) {
      expect(recovered.get(hash)).toEqual(bytes);
      expect(await getImageBytes(hash)).toEqual(bytes);
    }
  });

  it("a lazy reply that lands AFTER the caller's 10s deadline still verifies and stores - the caller only gets null", async () => {
    const bytes = uniqueBytes(6);
    const hash = await sha256HexOf(bytes);
    const gate = deferred<void>();
    const { client, calls } = recordingClient((_method, _params) =>
      gate.promise.then(() => ({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      })),
    );

    rootLandingImages(hash);
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const callerPromise = readCloudDraftImageBytes(hash, undefined);

    // Let the request actually dispatch before the deadline can mean anything.
    await flushFakeTimers(5);
    expect(calls).toHaveLength(1);

    // Cross the caller's bound while the reply is still withheld. Under the
    // pre-fix design this deleted `inFlightByHash` outright, so the reply
    // arriving afterward would have nowhere to verify or store into.
    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS + 1);
    await expect(callerPromise).resolves.toBeNull();

    // The late reply now lands. The transfer is still alive underneath -
    // only the caller gave up - so it decodes, verifies and stores.
    vi.useRealTimers();
    gate.resolve();
    await flushRealTimers(10);

    expect(await getImageBytes(hash)).toEqual(bytes);
  });

  it("stores a fifth image after four payload reads that never answer reach the transfer cap", async () => {
    const wedged = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const image = uniqueBytes(4);
        return { hash: await sha256HexOf(image) };
      }),
    );
    const bytes = uniqueBytes(4);
    const hash = await sha256HexOf(bytes);
    rootLandingImages(...wedged.map((image) => image.hash), hash);
    const { client } = recordingClient((_method, params) => {
      const { ref } = params as { ref: { sha256: string } };
      if (ref.sha256 !== hash) return new Promise<never>(() => {});
      return Promise.resolve({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      });
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const transfer = recoverCloudDraftImages({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [...wedged.map((image) => image.hash), hash],
    });
    // The four wedged reads have to be on the wire before the cap can
    // abandon them. The fifth stays behind those four slots until then.
    await flushFakeTimers(5);
    await vi.advanceTimersByTimeAsync(TRANSFER_CAP_MS);
    await flushFakeTimers(30);
    await transfer;
    expect(await getImageBytes(hash)).toEqual(bytes);
  });
});

describe("cloud-draft-image-recovery - stalled write-back (F4)", () => {
  afterEach(async () => {
    // Restore the real implementation the mock factory captured, so a later
    // test (or a re-run of this suite) is never left pointed at a
    // never-settling stub from a prior case.
    const actual = await vi.importActual<
      typeof import("@/lib/composer/landing-image-store")
    >("@/lib/composer/landing-image-store");
    putState.impl = (hash, bytes) => {
      const restore = actual.startImageRestore();
      return restore.putAtHash(hash, bytes).finally(() => {
        restore.end();
      });
    };
  });

  it("a write-back that never settles yields null to the caller within the 10s bound", async () => {
    putState.impl = () => new Promise<boolean>(() => {});
    const bytes = uniqueBytes(3);
    const hash = await sha256HexOf(bytes);
    const { client, calls } = recordingClient((_method, _params) =>
      Promise.resolve({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      }),
    );

    rootLandingImages(hash);
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const callerPromise = readCloudDraftImageBytes(hash, undefined);

    // Let the request settle and the (never-settling) write-back start.
    await flushFakeTimers(5);
    expect(calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(CALLER_READ_TIMEOUT_MS + 1);
    await expect(callerPromise).resolves.toBeNull();
  });

  it("positive control: a write-back that resolves true still returns the bytes to the caller", async () => {
    putState.impl = () => Promise.resolve(true);
    const bytes = uniqueBytes(3);
    const hash = await sha256HexOf(bytes);
    const { client } = recordingClient((_method, _params) =>
      Promise.resolve({
        outcome: {
          status: "ok" as const,
          bytesBase64: toBase64(bytes),
          byteLength: bytes.byteLength,
        },
      }),
    );

    rootLandingImages(hash);
    recordCloudDraftImageSources({
      identity: IDENTITY,
      hostId: "host-a",
      client,
      hashes: [hash],
    });

    const result = await readCloudDraftImageBytes(hash, undefined);
    expect(result).toEqual(bytes);
  });
});
