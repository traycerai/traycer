import { readdir, rm, stat } from "node:fs/promises";
import { basename } from "node:path";
import { errorCode } from "@traycer/protocol/config/credentials-fs";
import { isCredentialsReserveComplete } from "@traycer/protocol/config/credentials-reserve";
import { expect, vi } from "vitest";
import { createCliCredentialsStore } from "../../store/credentials-store";

const realSetImmediate = globalThis.setImmediate;
const realSetTimeout = globalThis.setTimeout;

const CREDENTIALS_TEARDOWN_TIMEOUT_MS = 10_000;
const CREDENTIALS_TEARDOWN_POLL_MS = 5;
const SETTLED_PASSES_REQUIRED = 3;

// Matches in-flight lock and atomic-write staging files created by
// CredentialsMutationStore, CredentialsReserve, withCredentialsLock, and
// createHostTokenFilePersistence while an operation still holds or stages I/O.
const ACTIVE_WRITER_ARTIFACT =
  /^(?:credentials(?:\.json)?\.(?:lock(?:\..+)?|(?:meta\.json\.|space-check\.)?[0-9a-f-]+\.tmp)|host-tokens\.[0-9a-f-]+\.tmp)$/;

export interface CredentialsDisposable {
  dispose(): void;
}

async function listActiveWriterArtifacts(directory: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(directory, { recursive: true });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return entries.filter((entry) =>
    ACTIVE_WRITER_ARTIFACT.test(basename(entry)),
  );
}

/**
 * Waits until any background credentials or host-token write inside `directory`
 * has finished and released `credentials.lock` (and any staging `.tmp` files),
 * using real timers so fake-timer suites never stall teardown.
 */
export async function waitForCredentialsDirectorySettled(
  directory: string,
): Promise<void> {
  if (directory === "") return;
  const deadline = performance.now() + CREDENTIALS_TEARDOWN_TIMEOUT_MS;
  let cleanPasses = 0;
  let lastActive: string[] = [];
  while (cleanPasses < SETTLED_PASSES_REQUIRED) {
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
    lastActive = await listActiveWriterArtifacts(directory);
    if (lastActive.length === 0) {
      cleanPasses += 1;
      continue;
    }
    cleanPasses = 0;
    if (performance.now() >= deadline) {
      throw new Error(
        `Timed out after ${CREDENTIALS_TEARDOWN_TIMEOUT_MS}ms waiting for credentials writer to finish in ${directory} (remaining: ${lastActive.join(", ")})`,
      );
    }
    await new Promise<void>((resolve) => {
      realSetTimeout(resolve, CREDENTIALS_TEARDOWN_POLL_MS);
    });
  }
}

/**
 * Disposes `disposables` synchronously, waits until any already-started
 * credentials store or reserve write inside `directory` has finished and
 * released `credentials.lock`, and removes `directory` once without `rm` retries.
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
 * test that then runs under fake timers. A store that waits for the file's
 * lock polls on `setTimeout` and `Date.now`, which stand still under fake
 * timers; the only holder besides the stores' own operations is a store's
 * background fill of that reserve, and a full reserve is never refilled under
 * the lock. Run it under real timers, before `vi.useFakeTimers()`, with the
 * store already pointed at `credentialsPath`.
 */
export async function completeCredentialsReserve(
  credentialsPath: string,
): Promise<void> {
  const store = createCliCredentialsStore();
  try {
    await vi.waitFor(
      async () => {
        expect(await isCredentialsReserveComplete(credentialsPath)).toBe(true);
        await expect(stat(`${credentialsPath}.lock`)).rejects.toMatchObject({
          code: "ENOENT",
        });
      },
      { timeout: 30_000, interval: 5 },
    );
  } finally {
    store.dispose();
  }
}
