import { onTestFinished } from "vitest";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { HostDirectoryService } from "@/lib/host";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "./sandbox-host-directory-fixture";

export interface Listing {
  /** Not started: a test subscribes what it needs first. */
  readonly directory: HostDirectoryService;
  readonly elapsed: () => number;
  /** When each listing was read. */
  readonly reads: readonly number[];
}

/** A real directory, its 60 s poll included, listing one computer. */
export function listingDirectory(
  entryAt: (
    elapsed: number,
  ) => RemoteHostDirectoryEntry | Promise<RemoteHostDirectoryEntry>,
  credentialGeneration: (() => number) | void,
): Listing {
  const startedAt = Date.now();
  const elapsed = (): number => Date.now() - startedAt;
  const reads: number[] = [];
  const directory = new HostDirectoryService({
    runnerHost: createFakeRunnerHost({}),
    remoteFetcher: async () => {
      reads.push(elapsed());
      return { kind: "hosts", entries: [await entryAt(elapsed())] };
    },
    onRegistryPollTick: null,
    authContextId: credentialGeneration ? () => "user-1" : null,
    credentialGeneration: credentialGeneration ?? null,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  onTestFinished(() => directory.dispose());
  return { directory, elapsed, reads };
}

export interface LateRelay {
  /** Started. */
  readonly listing: Listing;
  readonly auth: FakeSandboxBinding["auth"];
  /** When the wake was answered, on the listing's clock; `null` before. */
  readonly awakeAt: () => number | null;
}

/**
 * A suspended sandbox whose Resume is answered awake at once, and whose
 * computer the directory lists as resuming and offline until `relayMs` later.
 */
export async function sandboxWithLateRelay(
  hostId: string,
  relayMs: number,
): Promise<LateRelay> {
  let awakeAt: number | null = null;
  const listed = (state: HostSandboxState): RemoteHostDirectoryEntry => {
    const entry =
      state === "awake"
        ? sandboxHostEntry(hostId, null)
        : offlineSandboxHost(hostId);
    if (entry.sandbox === null) throw new Error("Expected sandbox facts");
    return { ...entry, sandbox: { ...entry.sandbox, state } };
  };
  const listing = listingDirectory((elapsed) => {
    if (awakeAt === null) return listed("suspended");
    return listed(elapsed >= awakeAt + relayMs ? "awake" : "resuming");
  });
  const asleep = sandboxSummaryFixture({
    id: "sbx_1",
    hostId,
    state: "suspended",
  });
  const awake: SandboxSummary = {
    ...asleep,
    state: "awake",
    wakeOperationId: "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11",
    lastTransitionAt: asleep.lastTransitionAt + 1,
  };
  const { auth } = createFakeSandboxBinding();
  auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      response: { sandboxes: [awakeAt === null ? asleep : awake] },
    }),
  );
  auth.runSandboxVerb.mockImplementation(() => {
    awakeAt = listing.elapsed();
    return Promise.resolve({
      kind: "ok",
      settled: true,
      state: "awake",
      sandbox: awake,
    });
  });
  await listing.directory.start();
  return { listing, auth, awakeAt: () => awakeAt };
}
