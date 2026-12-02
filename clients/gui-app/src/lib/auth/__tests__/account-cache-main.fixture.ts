import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountCacheAuthority as RendererAccountCacheAuthority } from "@traycer-clients/shared/auth/account-caches";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { DesktopAuthSessionSnapshot } from "../../../../../desktop/src/ipc-contracts/window-types";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  AccountCacheAuthority,
  type AccountCacheCredentials,
  type IdentityFiles,
} from "../../../../../desktop/src/electron-main/account-caches/account-cache-authority";

/**
 * The desktop main process's account cache authority, real down to the
 * preference ledger on disk, with one renderer face per window. Main's
 * revocations and changes reach a window the way IPC delivers them: after the
 * reply main sent before them.
 */

class MemoryIdentityFiles implements IdentityFiles {
  readonly saved = new Map<string, string>();

  list(): Promise<readonly string[]> {
    return Promise.resolve([...this.saved.keys()]);
  }

  read(name: string): Promise<string | null> {
    return Promise.resolve(this.saved.get(name) ?? null);
  }

  write(name: string, data: string): Promise<void> {
    this.saved.set(name, data);
    return Promise.resolve();
  }

  remove(name: string): Promise<void> {
    this.saved.delete(name);
    return Promise.resolve();
  }
}

export function signedIn(
  userId: string,
  token: string,
): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    credentialVersion: 0,
  };
}

/** A plain clock: nothing here waits on the ledger's retry timers. */
const clock = {
  now: () => Date.now(),
  schedule: () => ({ cancel: () => undefined }),
};

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface AccountCacheMain {
  readonly service: DesktopStateService;
  readonly session: DesktopAuthSession;
  readonly authority: AccountCacheAuthority;
  readonly identities: MemoryIdentityFiles;
  /**
   * The authority as a document of window `windowId` reaches it; another
   * `documentId` in the same window is the document a reload put there.
   */
  window(windowId: string, documentId: string): RendererAccountCacheAuthority;
  /** A sign-out receipt for `accountId`, applied and proven as main does. */
  retireByReceipt(accountId: string, receiptId: string): Promise<void>;
  /** Run every timer main has set, as if each one's time came. */
  runScheduled(): void;
  /** Quit and launch main again: same folder and saved identities, nothing published. */
  restart(): Promise<AccountCacheMain>;
  dispose(): Promise<void>;
}

interface MainOptions {
  /** What a window has published to main's session, or `null` for a cold launch. */
  readonly published: DesktopAuthSessionSnapshot | null;
  /** The credentials file, as main reads it. */
  readonly credentials: AccountCacheCredentials["current"];
}

async function launchMain(
  directory: string,
  identities: MemoryIdentityFiles,
  options: MainOptions,
): Promise<AccountCacheMain> {
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
    clock,
    logger,
  });
  await service.load();
  const session = new DesktopAuthSession();
  if (options.published !== null) session.set(options.published);
  const admissions = new DesktopStateAdmissions(session);
  admissions.trackRetirementReceipts(
    (id) => service.accountRetirementReceipt(id),
    () => service.stagingCutoffs(),
  );
  const revokeListeners = new Map<string, Set<(leaseId: string) => void>>();
  const changeListeners = new Set<() => void>();
  const scheduled = new Set<() => void>();
  let leases = 0;
  // After any reply main already sent: IPC delivers events in send order.
  const deliver = (run: () => void): void => {
    setTimeout(run, 0);
  };
  const authority = new AccountCacheAuthority({
    ledger: service,
    admissions,
    credentials: {
      current: options.credentials,
      onChange: () => () => undefined,
    },
    sealer: {
      available: () => true,
      seal: (plain) => `sealed:${plain}`,
      open: (sealed) =>
        sealed.startsWith("sealed:") ? sealed.slice("sealed:".length) : null,
    },
    files: identities,
    notifyRevoked: (windowId, leaseId) => {
      for (const listener of revokeListeners.get(windowId) ?? [])
        deliver(() => {
          listener(leaseId);
        });
    },
    broadcastChanged: () => {
      for (const listener of changeListeners) deliver(listener);
    },
    newLeaseId: () => `lease-${++leases}`,
    schedule: (_delayMs, run) => {
      scheduled.add(run);
      return () => {
        scheduled.delete(run);
      };
    },
    warn: () => undefined,
  });
  const window = (
    windowId: string,
    documentId: string,
  ): RendererAccountCacheAuthority => ({
    lease: (request) => authority.lease(windowId, documentId, request),
    release: (leaseId) => {
      authority.release(windowId, leaseId);
      return Promise.resolve();
    },
    retiredBuckets: (names) =>
      Promise.resolve(authority.retiredBuckets(windowId, documentId, names)),
    readIdentity: (leaseId) => authority.readIdentity(windowId, leaseId),
    identityFence: () => Promise.resolve(authority.identityFence()),
    writeIdentity: (fence, token, accountId, identity) =>
      authority.writeIdentity(fence, token, accountId, identity),
    onRevoked: (listener) => {
      const listeners = revokeListeners.get(windowId) ?? new Set();
      listeners.add(listener);
      revokeListeners.set(windowId, listeners);
      return () => {
        listeners.delete(listener);
      };
    },
    onAuthorityChanged: (listener) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
  });
  const stop = async (): Promise<void> => {
    authority.dispose();
    admissions.dispose();
    await service.flush();
  };
  return {
    service,
    session,
    authority,
    identities,
    window,
    runScheduled: () => {
      for (const run of [...scheduled]) {
        scheduled.delete(run);
        run();
      }
    },
    retireByReceipt: async (retired, receiptId) => {
      await service.observeAccountRetirements({
        receipts: [
          {
            accountHash: credentialAccountHash(retired),
            id: receiptId,
            epoch: 1,
          },
        ],
        evictedThrough: 0,
      });
      await service.flush();
    },
    restart: async () => {
      await stop();
      return launchMain(directory, identities, {
        published: null,
        credentials: options.credentials,
      });
    },
    dispose: async () => {
      await stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export async function startAccountCacheMain(
  options: MainOptions,
): Promise<AccountCacheMain> {
  const directory = await mkdtemp(join(tmpdir(), "account-cache-main-"));
  return launchMain(directory, new MemoryIdentityFiles(), options);
}
