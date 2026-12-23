import { copyFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  QUIT_STATE_FLUSH_TIMEOUT_MS,
  QuitGate,
  type QuitGateDeps,
} from "../quit-gate";
import { quitStateFlushes } from "../quit-state-flushes";
import {
  flushLegacyBrowserForgets,
  keepLegacyBrowserForgetsIn,
  legacyForgetsForHost,
  recordLegacyForgetAck,
  selectLegacyForgetsAccount,
} from "../../browser-view/storage/browser-legacy-jar";
import {
  browserForgetLedgerDigestForHost,
  flushBrowserForgetLedger,
  initBrowserForgetLedger,
  recordForgetLedgerAck,
  recordForgottenBrowserSite,
  releaseBrowserForgetLedgerConnection,
  selectBrowserForgetLedgerAccount,
} from "../../browser-view/storage/browser-forget-ledger";

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
}));

const never = (): Promise<void> => new Promise(() => undefined);

/** Desktop-state stores whose saves have all landed. */
function settledState() {
  return {
    windows: {
      flush: () => Promise.resolve(),
      isDrained: () => true,
      changeCount: () => 0,
    },
    service: {
      flush: () => Promise.resolve(),
      isDrained: () => true,
      unsavedStores: () => [],
    },
    geometry: { flushLatest: () => Promise.resolve() },
    endPicksCopy: () => Promise.resolve(),
  };
}

/**
 * A gate whose time limit runs on no clock: `limit` settles with the callback
 * the gate armed, and the case calls it to reach the limit.
 */
function gateWithLimitInHand(
  flushes: Pick<
    QuitGateDeps,
    "flushState" | "flushDesktopState" | "onFlushTimeout"
  >,
) {
  const limit = Promise.withResolvers<() => void>();
  const quitReached = Promise.withResolvers<void>();
  const quit = vi.fn(() => quitReached.resolve());
  const gate = new QuitGate({
    ...flushes,
    flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
    schedule: (_delayMs, callback) => {
      limit.resolve(callback);
      return { cancel: () => undefined };
    },
    quit,
  });
  return { gate, quit, limit, quitReached };
}

it.each(["window file", "records"] as const)(
  "quits at the time limit while the %s cannot finish saving, with the other saved",
  async (hung) => {
    const windows = {
      flush: vi.fn(hung === "window file" ? never : () => Promise.resolve()),
      isDrained: () => hung !== "window file",
      changeCount: () => 1,
    };
    const service = {
      flush: vi.fn(hung === "records" ? never : () => Promise.resolve()),
      isDrained: () => hung !== "records",
      unsavedStores: () => [],
    };
    const { gate, quit, limit, quitReached } = gateWithLimitInHand(
      quitStateFlushes({
        ...settledState(),
        windows,
        service,
        flushBrowserForgets: () => Promise.resolve(),
      }),
    );

    gate.release();
    const reachLimit = await limit.promise;
    expect(windows.flush).toHaveBeenCalledTimes(1);
    expect(service.flush).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();

    reachLimit();
    await quitReached.promise;
    expect(quit).toHaveBeenCalledTimes(1);
  },
);

it("quits at the time limit while the forget stores cannot finish saving, with the desktop state saved", async () => {
  const forgetsAsked = Promise.withResolvers<void>();
  const { gate, quit, limit, quitReached } = gateWithLimitInHand(
    quitStateFlushes({
      ...settledState(),
      flushBrowserForgets: () => {
        forgetsAsked.resolve();
        return never();
      },
    }),
  );

  gate.release();
  await forgetsAsked.promise;
  const reachLimit = await limit.promise;
  expect(quit).not.toHaveBeenCalled();

  reachLimit();
  await quitReached.promise;
  expect(quit).toHaveBeenCalledTimes(1);
});

const USER = "user-a";
const HOST = "host-1";
const CONNECTION = "connection-1";

function legacyPathsIn(folder: string) {
  return {
    markerPath: join(folder, "browser-legacy-jar-retired"),
    legacyLedgerPath: join(folder, "browser-forget-ledger.json"),
    legacyForgetsPath: join(folder, "browser-legacy-forgets.json"),
    credentialsPath: join(folder, "credentials.json"),
    accountCacheIdentityDirectory: join(folder, "identity"),
  };
}

/**
 * Releases the real quit gate over settled desktop-state stores, flushing the
 * forget stores as `desktop-startup.ts` does. Answers once the quit went
 * through: it copies `from` as it stands then to `to`, where the next launch
 * reads it. The limit never fires, so only the flushes can let the quit in.
 */
async function quitCopying(from: string, to: string): Promise<void> {
  const quitReached = Promise.withResolvers<void>();
  const gate = new QuitGate({
    ...quitStateFlushes({
      ...settledState(),
      flushBrowserForgets: async () => {
        await Promise.all([
          flushBrowserForgetLedger(),
          flushLegacyBrowserForgets(),
        ]);
      },
    }),
    flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
    schedule: () => ({ cancel: () => undefined }),
    quit: () => {
      copyFileSync(from, to);
      quitReached.resolve();
    },
  });
  gate.release();
  await quitReached.promise;
}

describe("quit flush of the forget stores", () => {
  let directory = "";
  // The owner starts an ack save and never awaits it. `afterEach` settles each
  // one before the folder goes: a save still writing into it fails the
  // removal with ENOTEMPTY.
  const inflight: Promise<void>[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "quit-forget-acks-"));
  });

  afterEach(async () => {
    await Promise.allSettled(inflight.splice(0));
    selectLegacyForgetsAccount(null);
    selectBrowserForgetLedgerAccount(null);
    releaseBrowserForgetLedgerConnection(CONNECTION);
    await rm(directory, { recursive: true, force: true });
  });

  it("keeps a home's ack of the shared ledger's forgets when the quit follows it at once", async () => {
    const first = legacyPathsIn(join(directory, "first"));
    const nextFolder = join(directory, "next");
    const next = legacyPathsIn(nextFolder);
    await mkdir(first.accountCacheIdentityDirectory, { recursive: true });
    await mkdir(nextFolder, { recursive: true });
    await writeFile(
      first.legacyLedgerPath,
      JSON.stringify({
        revision: 2,
        clearedThrough: 2,
        forgetAll: null,
        domains: [{ domain: "example.com", forgottenAt: 10, revision: 2 }],
        ackedByHost: [{ hostId: HOST, revision: 1 }],
        headlessOriginKeys: [],
      }),
    );
    await writeFile(
      join(
        first.accountCacheIdentityDirectory,
        `${credentialAccountHash(USER)}.json`,
      ),
      "{}",
    );
    await keepLegacyBrowserForgetsIn(first);
    selectLegacyForgetsAccount(USER);
    expect(legacyForgetsForHost(HOST)).not.toBeNull();

    inflight.push(recordLegacyForgetAck(HOST));
    await quitCopying(first.legacyForgetsPath, next.legacyForgetsPath);

    await keepLegacyBrowserForgetsIn(next);
    selectLegacyForgetsAccount(USER);
    expect(legacyForgetsForHost(HOST)).toBeNull();
  });

  it("keeps a home's ack of the account's own ledger when the quit follows it at once", async () => {
    const first = join(directory, "ledger.json");
    const next = join(directory, "ledger-next.json");
    await initBrowserForgetLedger(first);
    selectBrowserForgetLedgerAccount(USER);
    await recordForgottenBrowserSite("example.com");
    expect(
      browserForgetLedgerDigestForHost(HOST).domains.map(
        (entry) => entry.domain,
      ),
    ).toEqual(["example.com"]);

    inflight.push(
      recordForgetLedgerAck({
        hostId: HOST,
        connectionId: CONNECTION,
        revision: 1,
        sentRevision: 1,
      }),
    );
    await quitCopying(first, next);

    await initBrowserForgetLedger(next);
    selectBrowserForgetLedgerAccount(USER);
    expect(browserForgetLedgerDigestForHost(HOST).domains).toEqual([]);
  });
});
