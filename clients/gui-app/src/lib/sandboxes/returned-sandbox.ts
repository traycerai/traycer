import { accountContextSchema } from "@traycer/protocol/common/schemas";
import {
  parseStagedCreateOrigin,
  parseStagedTarget,
  stagedCreateOrigin,
  type StagedCreateOrigin,
} from "./returned-sandbox-target";
export { parseStagedTarget } from "./returned-sandbox-target";
import type { DesktopJsonValue } from "@/lib/windows/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  StagedSandbox,
  StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

/**
 * The sandbox a draft's given-back message was going to, kept with that
 * draft: its composer stages it again when it holds no pick of its own, so
 * the draft's Send goes there even after a reload. `clientRequestId` is a
 * create the server may have accepted, named again rather than billed twice.
 */
export interface ReturnedSandbox extends StagedCreateOrigin {
  readonly target: StagedSandboxTarget;
  readonly clientRequestId: string | null;
}

/**
 * A returned sandbox as a draft keeps it, with the account it was returned
 * under. Drafts are this window's, not an account's: only that account's
 * composer restores it, so the next account never sends into its team or
 * names its create again.
 */
export interface StoredReturnedSandbox extends ReturnedSandbox {
  readonly userId: string | null;
}

/**
 * Stamps a returned sandbox with the signed-in account. One already stored
 * keeps its own: an undo puts it back as it was.
 */
export function storeReturnedSandbox(
  returned: ReturnedSandbox | StoredReturnedSandbox,
): StoredReturnedSandbox {
  return {
    target: returned.target,
    clientRequestId: returned.clientRequestId,
    ...stagedCreateOrigin(returned),
    userId:
      "userId" in returned
        ? returned.userId
        : (useAuthStore.getState().contextMetadata?.userId ?? null),
  };
}

/** The draft's returned sandbox if `userId`'s account returned it, else null. */
export function returnedSandboxFor(
  stored: StoredReturnedSandbox | null,
  userId: string | null,
): StoredReturnedSandbox | null {
  return stored !== null && userId !== null && stored.userId === userId
    ? stored
    : null;
}

const supersedeBySurface = new Map<string, () => void>();

/**
 * The active composer on `surfaceKey` forgets its draft's returned sandbox
 * when the person picks a placement there. Returns the unsubscribe.
 */
export function onReturnedSandboxSuperseded(
  surfaceKey: string,
  forget: () => void,
): () => void {
  supersedeBySurface.set(surfaceKey, forget);
  return () => {
    if (supersedeBySurface.get(surfaceKey) === forget)
      supersedeBySurface.delete(surfaceKey);
  };
}

/**
 * The returned sandbox a composer restored onto each surface. Only a stage
 * restored there is ever released; a pick drops the mark. In memory only, as
 * composer stages are: a reload restores, and marks, again.
 */
const restoredBySurface = new Map<string, ReturnedSandbox>();

/** When the person last picked a placement on each surface, in this window. */
const pickedAtBySurface = new Map<string, number>();

/** A placement the person picked on `surfaceKey` supersedes a returned sandbox. */
export function supersedeReturnedSandbox(surfaceKey: string): void {
  pickedAtBySurface.set(surfaceKey, Date.now());
  restoredBySurface.delete(surfaceKey);
  supersedeBySurface.get(surfaceKey)?.();
}

/** The pick on `surfaceKey` was dropped, so it no longer supersedes one. */
export function forgetPlacementPick(surfaceKey: string): void {
  pickedAtBySurface.delete(surfaceKey);
}

/** Whether the person picked a placement on `surfaceKey` after `since`. */
export function placementPickedSince(
  surfaceKey: string,
  since: number,
): boolean {
  return (pickedAtBySurface.get(surfaceKey) ?? 0) > since;
}

/** Records that `returned` was restored onto `surfaceKey`. */
export function markReturnedSandboxRestored(
  surfaceKey: string,
  returned: ReturnedSandbox,
): void {
  restoredBySurface.set(surfaceKey, returned);
}

/** Whether the stage on `surfaceKey` was restored, not picked. */
export function returnedSandboxRestoredOn(surfaceKey: string): boolean {
  return restoredBySurface.has(surfaceKey);
}

/**
 * Takes the surface's mark if it is `returned`'s, and says whether it was. A
 * different one is a newer restore's, and stays for it to release.
 */
export function takeReturnedSandboxRestored(
  surfaceKey: string,
  returned: ReturnedSandbox,
): boolean {
  if (!sameReturnedSandbox(restoredBySurface.get(surfaceKey) ?? null, returned))
    return false;
  restoredBySurface.delete(surfaceKey);
  return true;
}

/**
 * Whether a stage is the returned destination, not a pick of the person's. A
 * sandbox not yet created is known by its create key; one whose create was
 * never sent has none, and is the unstarted stage of the same request.
 */
export function stageIsReturnedSandbox(
  stage: StagedSandbox | null,
  returned: ReturnedSandbox,
): boolean {
  if (stage === null) return false;
  const { target } = stage;
  if (returned.target.kind === "existing")
    return (
      target.kind === "existing" &&
      target.sandboxId === returned.target.sandboxId
    );
  if (target.kind !== "new") return false;
  if (returned.clientRequestId !== null)
    return (
      stage.clientRequestId === returned.clientRequestId &&
      stage.createTaskId === returned.createTaskId
    );
  return (
    stage.clientRequestId === null &&
    JSON.stringify(target) === JSON.stringify(returned.target)
  );
}

/** Whether two returned sandboxes name the same destination, create key and payer. */
export function sameReturnedSandbox(
  a: ReturnedSandbox | null,
  b: ReturnedSandbox | null,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.clientRequestId === b.clientRequestId &&
    a.createTaskId === b.createTaskId &&
    sameCreatePayer(a, b) &&
    JSON.stringify(a.target) === JSON.stringify(b.target)
  );
}

/** A key kept with no account is from before the field, when Personal paid. */
export function sameCreatePayer(
  a: StagedCreateOrigin,
  b: StagedCreateOrigin,
): boolean {
  return payingTeamId(a) === payingTeamId(b);
}

function payingTeamId({ createAccount }: StagedCreateOrigin): string | null {
  return createAccount?.type === "TEAM" ? createAccount.teamId : null;
}

/** The same destination, returned under the same account. */
export function sameStoredReturnedSandbox(
  a: StoredReturnedSandbox | null,
  b: StoredReturnedSandbox | null,
): boolean {
  return sameReturnedSandbox(a, b) && a?.userId === b?.userId;
}

/** The destination as plain JSON, for a store that takes no interfaces. */
export function returnedSandboxToJson(
  returned: StoredReturnedSandbox,
): DesktopJsonValue {
  return {
    target: stagedTargetToJson(returned.target),
    clientRequestId: returned.clientRequestId,
    ...(returned.createTaskId === undefined
      ? {}
      : { createTaskId: returned.createTaskId }),
    ...(returned.createAccount === undefined
      ? {}
      : { createAccount: { ...returned.createAccount } }),
    userId: returned.userId,
  };
}

/** A staged target as plain JSON; {@link parseStagedTarget} reads it back. */
export function stagedTargetToJson(
  target: StagedSandboxTarget,
): DesktopJsonValue {
  const configuration: DesktopJsonValue =
    target.configuration.kind === "personal"
      ? { kind: "personal" }
      : {
          kind: "team",
          teamId: target.configuration.teamId,
          teamName: target.configuration.teamName,
        };
  return target.kind === "existing"
    ? {
        kind: "existing",
        hostId: target.hostId,
        sandboxId: target.sandboxId,
        name: target.name,
        configuration,
        verb: target.verb,
      }
    : {
        kind: "new",
        ...(target.environmentId === undefined
          ? {}
          : { environmentId: target.environmentId }),
        configuration,
        shape: { ...target.shape },
        name: target.name,
        wakeString: target.wakeString,
        ...(target.account === undefined
          ? {}
          : { account: { ...target.account } }),
      };
}

/**
 * Rebuilds a persisted destination field by field: storage is untrusted. One
 * kept without an account is no account's, and is never restored.
 */
export function parseReturnedSandbox(
  value: unknown,
): StoredReturnedSandbox | null {
  if (!isRecord(value)) return null;
  const target = parseStagedTarget(value.target);
  if (target === null) return null;
  const origin = parseStagedCreateOrigin(value);
  if (
    origin === null ||
    (Object.keys(origin).length > 0 &&
      (target.kind !== "new" ||
        typeof value.clientRequestId !== "string" ||
        value.clientRequestId.trim() === ""))
  )
    return null;
  return {
    target,
    ...origin,
    clientRequestId:
      typeof value.clientRequestId === "string" ? value.clientRequestId : null,
    userId: typeof value.userId === "string" ? value.userId : null,
  };
}

/** Whether a persisted destination is unreadable only for who was to pay. */
export function returnedSandboxAccountLost(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.target)) return false;
  const { createAccount, ...rest } = value;
  const { account, ...target } = value.target;
  const lost = [createAccount, account].some(
    (named) => !accountContextSchema.optional().safeParse(named).success,
  );
  return lost && parseReturnedSandbox({ ...rest, target }) !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
