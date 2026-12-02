import { randomUUID } from "node:crypto";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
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
import { describeLogError, log } from "../app/logger";

/** Where saved identities live and how they are sealed; production passes Electron's. */
export interface AccountCacheIo {
  readonly sealer: IdentitySealer;
  readonly files: IdentityFiles;
}

export interface AccountCacheIpcBridge {
  readonly authSession: { get(): { readonly token: string | null } };
  readonly disposeFns: Array<() => void>;
  readonly windowRegistry: {
    getRecordById(windowId: string): { readonly windowId: string } | null;
    getRecordByWebContentsId(id: number): { readonly windowId: string } | null;
    on(event: "change", listener: () => void): void;
    off(event: "change", listener: () => void): void;
  };
  handleInvoke(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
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
const leaseRequestSchema = z.strictObject({
  accountId: idSchema,
  token: z
    .string()
    .min(1)
    .max(64 * 1024)
    .nullable(),
});
const bucketNamesSchema = z
  .array(z.string().max(MAX_ID_LENGTH))
  .max(MAX_BUCKETS);
const identitySchema = z.string().min(1).max(MAX_IDENTITY_LENGTH);
const validatedAtSchema = z.number().finite();

/**
 * The account cache surface: leases, bucket retirement and the saved
 * identity, every one judged against the window that asked
 * (`AccountCacheAuthority`).
 */
export function registerAccountCacheIpc(
  bridge: AccountCacheIpcBridge,
  ledger: AccountCacheLedger,
  admissions: AccountCacheAdmissions,
  io: AccountCacheIo,
): AccountCacheAuthority {
  const authority = new AccountCacheAuthority({
    ledger,
    admissions,
    currentToken: () => bridge.authSession.get().token,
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
    warn: (message, error) => {
      log.warn(message, { error: describeLogError(error) });
    },
  });
  const windowOf = (event: IpcMainInvokeEvent): string | null =>
    bridge.windowRegistry.getRecordByWebContentsId(event.sender.id)?.windowId ??
    null;

  // A closed window's leases go with it, so their buckets can be deleted.
  const known = new Set<string>();
  const releaseClosedWindows = (): void => {
    for (const windowId of [...known]) {
      if (bridge.windowRegistry.getRecordById(windowId) !== null) continue;
      known.delete(windowId);
      authority.windowClosed(windowId);
    }
  };
  bridge.handleInvoke(RunnerHostInvoke.accountCachesBegin, (event) => {
    const windowId = windowOf(event);
    if (windowId === null) return;
    known.add(windowId);
    authority.windowClosed(windowId);
  });
  bridge.handleInvoke(RunnerHostInvoke.accountCachesLease, (event, raw) => {
    const windowId = windowOf(event);
    if (windowId === null) return { kind: "held" };
    known.add(windowId);
    return authority.lease(windowId, leaseRequestSchema.parse(raw));
  });
  bridge.handleInvoke(RunnerHostInvoke.accountCachesRelease, (event, raw) => {
    const windowId = windowOf(event);
    if (windowId !== null) authority.release(windowId, idSchema.parse(raw));
  });
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesRetiredBuckets,
    (_event, raw) => authority.retiredBuckets(bucketNamesSchema.parse(raw)),
  );
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesReadIdentity,
    (event, raw) => {
      const windowId = windowOf(event);
      if (windowId === null) return null;
      return authority.readIdentity(windowId, idSchema.parse(raw));
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesWriteIdentity,
    (event, rawLease, rawIdentity, rawValidatedAt) => {
      const windowId = windowOf(event);
      if (windowId === null) return;
      return authority.writeIdentity(
        windowId,
        idSchema.parse(rawLease),
        identitySchema.parse(rawIdentity),
        validatedAtSchema.parse(rawValidatedAt),
      );
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.accountCachesForgetIdentity,
    (event, raw) => {
      const windowId = windowOf(event);
      if (windowId === null) return;
      return authority.forgetIdentity(windowId, idSchema.parse(raw));
    },
  );

  bridge.windowRegistry.on("change", releaseClosedWindows);
  bridge.disposeFns.push(() => {
    bridge.windowRegistry.off("change", releaseClosedWindows);
    authority.dispose();
  });
  return authority;
}
