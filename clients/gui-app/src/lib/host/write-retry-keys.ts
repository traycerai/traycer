import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";

/**
 * Retry identities for the writes a person makes once: a comment or reply, a
 * new artifact, a delete.
 *
 * Each write is sent under a key, so a send whose answer was lost is sent again
 * under it and the host applies the write once. A write that ends without an
 * answer keeps its key: the same request sent again (the person's Retry) is
 * answered from the host's record of the first. An answer, applied or refused,
 * releases the key, so the next identical request is a new write.
 *
 * Kept as long as a host keeps a key's answer (`RPC_IDEMPOTENCY_TTL_MS` on the
 * host, 10 min). After that a repeat runs again on the host whatever its key.
 */
const OPEN_KEY_TTL_MS = 10 * 60 * 1_000;

export interface WriteRetryKey {
  readonly identity: string;
  readonly key: string;
  readonly hostId: string | null;
}

const openKeys = new Map<string, { readonly key: string; atMs: number }>();
const keysByVariables = new WeakMap<object, WriteRetryKey>();

/**
 * The key for one write of `request` through `client`. `scope` names the
 * write, so two writes with equal requests never share a key.
 */
export function claimWriteRetryKey(
  scope: string,
  client: HostRequester<HostRpcRegistry> | null,
  request: unknown,
): WriteRetryKey {
  const now = Date.now();
  for (const [identity, open] of openKeys)
    if (now - open.atMs >= OPEN_KEY_TTL_MS) openKeys.delete(identity);
  const hostId = client?.getActiveHostId() ?? null;
  const identity = JSON.stringify([
    scope,
    hostId,
    client?.getRequestContextUserId() ?? null,
    request,
  ]);
  const key = openKeys.get(identity)?.key ?? crypto.randomUUID();
  openKeys.set(identity, { key, atMs: now });
  return { identity, key, hostId };
}

/**
 * `error` is null when the host answered with success. Returns whether the
 * write was answered, which releases its key.
 */
export function settleWriteRetryKey(
  claim: WriteRetryKey,
  error: unknown,
): boolean {
  if (
    error !== null &&
    !(
      error instanceof HostRpcError &&
      hostWriteFailureOutcome(error, claim.hostId) === "refused"
    )
  )
    return false;
  if (openKeys.get(claim.identity)?.key === claim.key)
    openKeys.delete(claim.identity);
  return true;
}

/**
 * {@link claimWriteRetryKey} for one mutation's variables: a Retry that runs
 * the same variables again while the write is unanswered sends the same key.
 */
export function writeRetryKeyFor(
  variables: object,
  scope: string,
  client: HostRequester<HostRpcRegistry> | null,
  request: unknown,
): string {
  const claimed = keysByVariables.get(variables);
  if (claimed !== undefined) return claimed.key;
  const claim = claimWriteRetryKey(scope, client, request);
  keysByVariables.set(variables, claim);
  return claim.key;
}

export function settleWriteRetryKeyFor(
  variables: object,
  error: unknown,
): void {
  const claim = keysByVariables.get(variables);
  if (claim !== undefined && settleWriteRetryKey(claim, error))
    keysByVariables.delete(variables);
}

const keysByWrite = new WeakMap<object, string>();

/**
 * One key per mutation's variables and nothing shared across presses: for a
 * write that sets a value (an edit, resolve or reopen), where a repeat with
 * equal params after a different answered write is a new intent. Reusing an
 * unanswered key there would replay the stale answer and apply nothing. The
 * messenger's replay of one press still carries the key, and setting a value
 * twice is harmless.
 */
export function writeKeyForVariables(variables: object): string {
  const known = keysByWrite.get(variables);
  if (known !== undefined) return known;
  const key = crypto.randomUUID();
  keysByWrite.set(variables, key);
  return key;
}
