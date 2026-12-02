import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { StoredCredentials } from "@traycer/protocol/config/credentials";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import {
  AccountCacheAuthority,
  type AccountCacheAdmissions,
  type AccountCacheLedger,
  type IdentityFiles,
  type IdentitySealer,
} from "../account-caches/account-cache-authority";
import { log } from "../app/logger";

/** Where saved identities live and how they are sealed; production passes Electron's. */
export interface AccountCacheIo {
  readonly sealer: IdentitySealer;
  readonly files: IdentityFiles;
}

/** What the handlers read of an invoke: the sender, and its frame while it still shows the document. */
export interface AccountCacheIpcEvent {
  /** `null` once the frame navigated away from the document that sent it. */
  readonly senderFrame: object | null;
  readonly sender: {
    readonly id: number;
    on(event: "render-process-gone", listener: () => void): unknown;
    removeListener(event: "render-process-gone", listener: () => void): unknown;
  };
}

export interface AccountCacheIpcBridge {
  /** The credentials file; without it no identity lease is granted. */
  readonly authTokenStore?: {
    readonly get?: () => Promise<StoredCredentials | null>;
    readonly subscribe?: (listener: () => void) => () => void;
  };
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    getRecordById(windowId: string): { readonly windowId: string } | null;
    getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
    on(event: "change", listener: () => void): void;
    off(event: "change", listener: () => void): void;
  };
  handleInvoke(
    channel: string,
    handler: (event: AccountCacheIpcEvent, ...args: unknown[]) => unknown,
  ): void;
  fanOut(channel: string, payload: unknown): void;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
}

const MAX_ID_LENGTH = 512;
const MAX_IDENTITY_LENGTH = 256 * 1024;
const MAX_BUCKETS = 4096;

const idSchema = z.string().min(1).max(MAX_ID_LENGTH);
const tokenSchema = z
  .string()
  .min(1)
  .max(64 * 1024);
const leaseRequestSchema = z.discriminatedUnion("purpose", [
  z.strictObject({ purpose: z.literal("chat-parts"), accountId: idSchema }),
  z.strictObject({
    purpose: z.literal("identity"),
    token: tokenSchema,
  }),
]);
const bucketNamesSchema = z
  .array(z.string().max(MAX_ID_LENGTH))
  .max(MAX_BUCKETS);
const identitySchema = z.string().min(1).max(MAX_IDENTITY_LENGTH);
const fenceSchema = z.strictObject({
  boot: idSchema,
  ceiling: z.number().int().nonnegative(),
  order: z.number().int().nonnegative(),
});

/**
 * The account cache surface: leases, bucket retirement and the saved
 * identity, every one judged against the window that asked
 * (`AccountCacheAuthority`).
 *
 * A window's leases are released by the window, or all at once when it
 * closes. A runtime restarted inside a live document keeps the old runtime's
 * leases until its adapters release them, so a bucket one of them still has
 * open is never offered for deletion. A document that went, by a reload or a
 * crash, can open nothing more, so main ends its leases itself.
 */
export function registerAccountCacheIpc(
  bridge: AccountCacheIpcBridge,
  ledger: AccountCacheLedger,
  admissions: AccountCacheAdmissions,
  io: AccountCacheIo,
): AccountCacheAuthority {
  const store = bridge.authTokenStore;
  const authority = new AccountCacheAuthority({
    ledger,
    admissions,
    credentials: {
      current: async () => {
        const stored = store?.get === undefined ? null : await store.get();
        return stored === null
          ? null
          : { accountId: stored.user.id, token: stored.token };
      },
      onChange: (listener) =>
        store?.subscribe === undefined
          ? () => undefined
          : store.subscribe(() => {
              listener();
            }),
    },
    sealer: io.sealer,
    files: io.files,
    notifyRevoked: (windowId, leaseId) => {
      bridge.safeSendToWindow(
        windowId,
        RunnerHostEvent.accountCachesRevoked,
        leaseId,
      );
    },
    broadcastChanged: () => {
      bridge.fanOut(RunnerHostEvent.accountCachesChanged, null);
    },
    newLeaseId: () => randomUUID(),
    schedule: (delayMs, run) => {
      const timer = setTimeout(run, delayMs);
      return () => {
        clearTimeout(timer);
      };
    },
    warn: (message, code) => {
      log.warn(message, { code });
    },
  });
  const windowOf = (event: AccountCacheIpcEvent): string | null =>
    bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)?.windowId ??
    null;
  /**
   * The window of a document still in its frame. A request a document sent
   * before its frame navigated is answered as for no window, so a replaced
   * document cannot take a lease or end the one that replaced it.
   */
  const liveWindowOf = (event: AccountCacheIpcEvent): string | null =>
    event.senderFrame === null ? null : windowOf(event);

  /** Each window that asked, and how to stop hearing its renderer die. */
  const known = new Map<string, () => void>();
  const observe = (
    windowId: string,
    contents: AccountCacheIpcEvent["sender"],
  ): void => {
    if (known.has(windowId)) return;
    const gone = (): void => {
      authority.documentGone(windowId);
    };
    contents.on("render-process-gone", gone);
    known.set(windowId, () => {
      contents.removeListener("render-process-gone", gone);
    });
  };
  const forget = (windowId: string): void => {
    known.get(windowId)?.();
    known.delete(windowId);
  };
  const releaseClosedWindows = (): void => {
    for (const windowId of [...known.keys()]) {
      if (bridge.windowRegistry.getRecordById(windowId) !== null) continue;
      forget(windowId);
      authority.windowClosed(windowId);
    }
  };
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesLease,
    (event, rawDocument, raw) => {
      const windowId = liveWindowOf(event);
      if (windowId === null) return { kind: "held" };
      observe(windowId, event.sender);
      return authority.lease(
        windowId,
        idSchema.parse(rawDocument),
        leaseRequestSchema.parse(raw),
      );
    },
  );
  bridge.handleInvoke(RunnerHostInvoke.accountCachesRelease, (event, raw) => {
    const windowId = windowOf(event);
    if (windowId !== null) authority.release(windowId, idSchema.parse(raw));
  });
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesRetiredBuckets,
    (event, rawDocument, raw) => {
      const windowId = liveWindowOf(event);
      if (windowId === null) return [];
      observe(windowId, event.sender);
      return authority.retiredBuckets(
        windowId,
        idSchema.parse(rawDocument),
        bucketNamesSchema.parse(raw),
      );
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesReadIdentity,
    (event, raw) => {
      const windowId = windowOf(event);
      if (windowId === null) return null;
      return authority.readIdentity(windowId, idSchema.parse(raw));
    },
  );
  bridge.handleInvoke(RunnerHostInvoke.accountCachesIdentityFence, () =>
    authority.identityFence(),
  );
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesWriteIdentity,
    (_event, rawFence, rawToken, rawAccount, rawIdentity) =>
      authority.writeIdentity(
        fenceSchema.parse(rawFence),
        tokenSchema.parse(rawToken),
        idSchema.parse(rawAccount),
        identitySchema.parse(rawIdentity),
      ),
  );
  bridge.windowRegistry.on("change", releaseClosedWindows);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", releaseClosedWindows);
    for (const windowId of [...known.keys()]) forget(windowId);
    authority.dispose();
  });
  return authority;
}
