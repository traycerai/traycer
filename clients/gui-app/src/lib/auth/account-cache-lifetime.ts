import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { RendererAccountRetirement } from "@traycer-clients/shared/auth/account-retirement";

/**
 * The latest retirement receipt main holds for each account, as this window
 * last read it. A receipt marks a sign-out, so account caches written for an
 * account under an older receipt (or none) date from before its sign-out.
 *
 * `undefined` where no receipts reach this window (the web): its caches have
 * one lifetime for the device. `null` on the desktop until the first read.
 */
let latestReceipts: ReadonlyMap<string, string> | null | undefined;

export type AccountCacheLifetime =
  | { readonly kind: "device" }
  | { readonly kind: "unknown" }
  | {
      readonly kind: "account";
      readonly accountHash: string;
      /** The stamp of writes made now: the latest receipt, or `none`. */
      readonly stamp: string;
    };

/** The stamp of a lifetime no sign-out has ended yet. */
export const NO_RETIREMENT_STAMP = "none";

/** This window reads main's receipts: its caches follow them from now on. */
export function expectRetirementReceipts(): void {
  if (latestReceipts === undefined) latestReceipts = null;
}

/** No receipts will reach this window after all: one device lifetime. */
export function forgoRetirementReceipts(): void {
  latestReceipts = undefined;
  releaseAccountCacheWriters();
}

export function noteRetirementReceipts(
  receipts: readonly RendererAccountRetirement[],
): void {
  latestReceipts = new Map(
    receipts.map((receipt) => [receipt.accountHash, receipt.id]),
  );
}

const waiters: Array<() => void> = [];

/**
 * Runs `write` once this window knows its account cache lifetimes: now, or
 * after its first read of main's receipts has retired what they ended.
 */
export function whenAccountCacheLifetimesKnown(write: () => void): void {
  if (latestReceipts === null) waiters.push(write);
  else write();
}

/** The first read has retired what its receipts ended: run held writes. */
export function releaseAccountCacheWriters(): void {
  for (const write of waiters.splice(0)) write();
}

export function accountCacheLifetime(accountId: string): AccountCacheLifetime {
  if (latestReceipts === undefined) return { kind: "device" };
  if (latestReceipts === null) return { kind: "unknown" };
  const accountHash = accountBucketHash(accountId);
  return {
    kind: "account",
    accountHash,
    stamp: latestReceipts.get(accountHash) ?? NO_RETIREMENT_STAMP,
  };
}
