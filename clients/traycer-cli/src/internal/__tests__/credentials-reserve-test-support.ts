import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { errorCode } from "@traycer/protocol/config/credentials-fs";
import {
  CredentialsReserve,
  isCredentialsReserveComplete,
} from "@traycer/protocol/config/credentials-reserve";
import { vi } from "vitest";
import { createCliCredentialsStore } from "../../store/credentials-store";

// 2,000 ms gives 3 s of headroom inside Vitest's default 5 s test budget and
// 8 s of headroom inside Vitest's default 10 s afterEach hook budget, so a
// leaked lock or wedged writer always reports its path before the runner cuts in.
const CREDENTIALS_TEARDOWN_TIMEOUT_MS = 2_000;
const CREDENTIALS_TEARDOWN_POLL_MS = 5;

// Matches in-flight lock and atomic-write staging files created by
// CredentialsMutationStore, CredentialsReserve, withCredentialsLock, and
// createHostTokenFilePersistence while an operation holds or stages I/O.
const ACTIVE_WRITER_ARTIFACT =
  /^(?:credentials(?:\.json)?\.(?:lock(?:\..+)?|(?:meta\.json\.|space-check\.)?[0-9a-f-]+\.tmp)|host-tokens\.[0-9a-f-]+\.tmp)$/;

const prototypePatchedKey = Symbol.for(
  "traycer.vitest.credentialsReservePrototypePatched",
);

interface TrackedReserveOperation {
  readonly credentialsPath: string;
  readonly promise: Promise<void>;
}

interface ActiveWriteCounter {
  count: number;
  readonly finish: () => void;
}

interface CredentialsReserveTrackerState {
  readonly realSetImmediate: typeof globalThis.setImmediate;
  readonly realSetTimeout: typeof globalThis.setTimeout;
  readonly realClearTimeout: typeof globalThis.clearTimeout;
  readonly realNowMs: () => number;
  readonly activeWritesByReserve: WeakMap<object, ActiveWriteCounter>;
  readonly inFlight: Set<TrackedReserveOperation>;
}

declare global {
  var __traycerCredentialsReserveTrackerState:
    | CredentialsReserveTrackerState
    | undefined;
}

function getTrackerState(): CredentialsReserveTrackerState {
  const existing = globalThis.__traycerCredentialsReserveTrackerState;
  if (existing !== undefined) {
    return existing;
  }
  const created: CredentialsReserveTrackerState = {
    realSetImmediate: globalThis.setImmediate,
    realSetTimeout: globalThis.setTimeout,
    realClearTimeout: globalThis.clearTimeout,
    realNowMs: globalThis.performance.now.bind(globalThis.performance),
    activeWritesByReserve: new WeakMap(),
    inFlight: new Set(),
  };
  globalThis.__traycerCredentialsReserveTrackerState = created;
  return created;
}

const tracker = getTrackerState();

function reserveCredentialsPath(instance: object): string {
  const value: unknown = Reflect.get(instance, "credentialsPath");
  return typeof value === "string" ? value : "";
}

function wrapAsyncReserveMethod(
  prototype: object,
  methodName: "fill" | "probe" | "release",
): void {
  const original: unknown = Reflect.get(prototype, methodName);
  if (typeof original !== "function") {
    throw new Error(`CredentialsReserve.prototype.${methodName} is missing`);
  }
  Reflect.set(
    prototype,
    methodName,
    function trackedReserveAsyncMethod(
      this: object,
      ...args: unknown[]
    ): Promise<unknown> {
      const credentialsPath = reserveCredentialsPath(this);
      let finish: () => void = () => undefined;
      const promise = new Promise<void>((resolvePromise) => {
        finish = resolvePromise;
      });
      const entry: TrackedReserveOperation = { credentialsPath, promise };
      tracker.inFlight.add(entry);
      let outcome: unknown;
      try {
        outcome = Reflect.apply(original, this, args);
      } catch (error) {
        tracker.inFlight.delete(entry);
        finish();
        throw error;
      }
      return Promise.resolve(outcome).finally(() => {
        tracker.inFlight.delete(entry);
        finish();
      });
    },
  );
}

function installCredentialsReserveTrackerOnPrototype(prototype: object): void {
  if (Reflect.get(prototype, prototypePatchedKey) === true) return;
  Reflect.defineProperty(prototype, prototypePatchedKey, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });

  wrapAsyncReserveMethod(prototype, "fill");
  wrapAsyncReserveMethod(prototype, "probe");
  wrapAsyncReserveMethod(prototype, "release");

  const originalBegin: unknown = Reflect.get(prototype, "begin");
  const originalEnd: unknown = Reflect.get(prototype, "end");
  if (
    typeof originalBegin !== "function" ||
    typeof originalEnd !== "function"
  ) {
    throw new Error("CredentialsReserve.prototype.begin/end is missing");
  }

  Reflect.set(
    prototype,
    "begin",
    function trackedReserveBegin(this: object, ...args: unknown[]): unknown {
      const existing = tracker.activeWritesByReserve.get(this);
      if (existing !== undefined) {
        existing.count += 1;
      } else {
        const credentialsPath = reserveCredentialsPath(this);
        let finishPromise: () => void = () => undefined;
        const promise = new Promise<void>((resolvePromise) => {
          finishPromise = resolvePromise;
        });
        const entry: TrackedReserveOperation = { credentialsPath, promise };
        tracker.inFlight.add(entry);
        tracker.activeWritesByReserve.set(this, {
          count: 1,
          finish: () => {
            tracker.inFlight.delete(entry);
            finishPromise();
          },
        });
      }
      return Reflect.apply(originalBegin, this, args);
    },
  );

  Reflect.set(
    prototype,
    "end",
    function trackedReserveEnd(this: object, ...args: unknown[]): unknown {
      try {
        return Reflect.apply(originalEnd, this, args);
      } finally {
        const existing = tracker.activeWritesByReserve.get(this);
        if (existing !== undefined) {
          existing.count -= 1;
          if (existing.count <= 0) {
            tracker.activeWritesByReserve.delete(this);
            existing.finish();
          }
        }
      }
    },
  );
}

installCredentialsReserveTrackerOnPrototype(CredentialsReserve.prototype);

const actualCredentialsReserve = await vi.importActual<
  typeof import("@traycer/protocol/config/credentials-reserve")
>("@traycer/protocol/config/credentials-reserve");
installCredentialsReserveTrackerOnPrototype(
  actualCredentialsReserve.CredentialsReserve.prototype,
);

// Standard dynamic `import()` graphs after `vi.resetModules()` receive tracking
// through this `vi.doMock` factory; suites that also load `vi.importActual()`
// subtrees after `vi.resetModules()` re-import this module after the reset so
// the fresh actual cache prototype is instrumented too.
vi.doMock(
  "@traycer/protocol/config/credentials-reserve",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/config/credentials-reserve")
      >();
    installCredentialsReserveTrackerOnPrototype(
      actual.CredentialsReserve.prototype,
    );
    return actual;
  },
);

export interface CredentialsDisposable {
  dispose(): void;
}

function nextRealImmediate(): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    tracker.realSetImmediate(resolvePromise);
  });
}

function sleepRealMs(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    tracker.realSetTimeout(resolvePromise, Math.max(1, Math.ceil(ms)));
  });
}

function waitForPromisesOrTimeout(
  promises: readonly Promise<void>[],
  timeoutMs: number,
): Promise<boolean> {
  return new Promise<boolean>((resolvePromise) => {
    let settled = false;
    const timer = tracker.realSetTimeout(
      () => {
        if (settled) return;
        settled = true;
        resolvePromise(true);
      },
      Math.max(1, Math.ceil(timeoutMs)),
    );
    void Promise.allSettled(promises).then(() => {
      if (settled) return;
      settled = true;
      tracker.realClearTimeout(timer);
      resolvePromise(false);
    });
  });
}

function isPathInsideDirectory(targetPath: string, directory: string): boolean {
  if (targetPath === "") return false;
  const resolvedDirectory = resolve(directory);
  const resolvedTarget = resolve(targetPath);
  return (
    resolvedTarget === resolvedDirectory ||
    resolvedTarget.startsWith(resolvedDirectory + sep)
  );
}

function inFlightOperationsForDirectory(
  directory: string,
): TrackedReserveOperation[] {
  const matching: TrackedReserveOperation[] = [];
  for (const entry of tracker.inFlight) {
    if (isPathInsideDirectory(entry.credentialsPath, directory)) {
      matching.push(entry);
    }
  }
  return matching;
}

async function listActiveWriterArtifactPaths(
  directory: string,
): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(directory, { recursive: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return entries
    .filter((entry) => ACTIVE_WRITER_ARTIFACT.test(basename(entry)))
    .map((entry) => join(directory, entry));
}

function describeRemainingBlockers(
  directory: string,
  artifactPaths: readonly string[],
  inFlight: readonly TrackedReserveOperation[],
): string[] {
  return [
    ...artifactPaths,
    ...inFlight.map(
      (op) => `in-flight credentials operation on ${op.credentialsPath}`,
    ),
  ].filter((item) => item.length > 0 || directory.length > 0);
}

/**
 * Waits until any in-flight `CredentialsReserve` / `CredentialsMutationStore`
 * operation (including pre-lock `mkdir` before `credentials.lock` is linked)
 * and any on-disk `credentials.lock` or atomic-write `.tmp` staging file inside
 * `directory` have cleared, using an independent real clock and timer with
 * headroom below Vitest's default test and hook timeouts.
 */
export async function waitForCredentialsDirectorySettled(
  directory: string,
): Promise<void> {
  if (directory === "") return;
  const deadline = tracker.realNowMs() + CREDENTIALS_TEARDOWN_TIMEOUT_MS;

  while (true) {
    await nextRealImmediate();
    const artifactPaths = await listActiveWriterArtifactPaths(directory);
    const inFlight = inFlightOperationsForDirectory(directory);
    const blockers = describeRemainingBlockers(
      directory,
      artifactPaths,
      inFlight,
    );
    if (blockers.length === 0) return;

    const remainingMs = deadline - tracker.realNowMs();
    if (remainingMs <= 0) {
      throw new Error(
        `Timed out after ${CREDENTIALS_TEARDOWN_TIMEOUT_MS}ms waiting for credentials writer to finish in ${directory} (remaining: ${blockers.join(", ")})`,
      );
    }

    if (inFlight.length > 0) {
      const timedOut = await waitForPromisesOrTimeout(
        inFlight.map((op) => op.promise),
        remainingMs,
      );
      if (timedOut) {
        const latestArtifacts = await listActiveWriterArtifactPaths(directory);
        const latestInFlight = inFlightOperationsForDirectory(directory);
        const latestBlockers = describeRemainingBlockers(
          directory,
          latestArtifacts,
          latestInFlight,
        );
        const detail =
          latestBlockers.length > 0
            ? latestBlockers.join(", ")
            : blockers.join(", ");
        throw new Error(
          `Timed out after ${CREDENTIALS_TEARDOWN_TIMEOUT_MS}ms waiting for credentials writer to finish in ${directory} (remaining: ${detail})`,
        );
      }
      continue;
    }

    await sleepRealMs(Math.min(CREDENTIALS_TEARDOWN_POLL_MS, remainingMs));
  }
}

/**
 * Disposes `disposables` synchronously, waits until any in-flight credentials
 * store or reserve operation inside `directory` has finished and released
 * `credentials.lock`, and removes `directory` once without `rm` retries. Leaves
 * `directory` intact if the bounded wait times out.
 */
export async function disposeAndRemoveCredentialsDirectory(
  directory: string,
  disposables: readonly CredentialsDisposable[],
): Promise<void> {
  for (const item of disposables) {
    item.dispose();
  }
  if (directory === "") return;
  await waitForCredentialsDirectorySettled(directory);
  await rm(directory, { recursive: true, force: true });
}

/**
 * Leaves the credentials file's space reserve full and its lock free, for a
 * test that then runs under fake timers. Uses the independent real clock and
 * bounded budget so neither fake timers nor a leaked lock can stall into the
 * runner's own timeout.
 */
export async function completeCredentialsReserve(
  credentialsPath: string,
): Promise<void> {
  const store = createCliCredentialsStore();
  const deadline = tracker.realNowMs() + CREDENTIALS_TEARDOWN_TIMEOUT_MS;
  try {
    while (true) {
      const complete = await isCredentialsReserveComplete(credentialsPath);
      let lockFree = false;
      if (complete) {
        try {
          await stat(`${credentialsPath}.lock`);
        } catch (error) {
          if (errorCode(error) === "ENOENT") lockFree = true;
          else throw error;
        }
      }
      if (complete && lockFree) break;
      const remainingMs = deadline - tracker.realNowMs();
      if (remainingMs <= 0) {
        throw new Error(
          `Timed out after ${CREDENTIALS_TEARDOWN_TIMEOUT_MS}ms waiting for credentials reserve to complete at ${credentialsPath}.lock`,
        );
      }
      await sleepRealMs(Math.min(CREDENTIALS_TEARDOWN_POLL_MS, remainingMs));
    }
  } finally {
    store.dispose();
    await waitForCredentialsDirectorySettled(dirname(credentialsPath));
  }
}
