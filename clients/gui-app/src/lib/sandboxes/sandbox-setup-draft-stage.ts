import type { DesktopJsonValue } from "@/lib/windows/types";
import { stagedTargetToJson } from "@/lib/sandboxes/returned-sandbox";
export { parseSandboxSetupStage } from "./sandbox-setup-stage-parse";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

/**
 * Where a draft the app opened to set up an environment sends: the new
 * sandbox the opener staged, until the person picks another sandbox or shape
 * on the draft. The pick belongs to the account that made it; under any other
 * account the draft goes back to the opener's sandbox. Kept as the opener
 * resolved it: a later catalogue or default change does not reshape it.
 */
export interface SandboxSetupDraftStage {
  readonly opened: Extract<StagedSandboxTarget, { readonly kind: "new" }>;
  readonly picked: {
    readonly target: StagedSandboxTarget;
    readonly userId: string;
  } | null;
}

/** The target the draft stages under `userId`'s account. */
export function sandboxSetupStageTarget(
  record: SandboxSetupDraftStage,
  userId: string | null,
): StagedSandboxTarget {
  return record.picked !== null && record.picked.userId === userId
    ? record.picked.target
    : record.opened;
}

/** The record after `userId` picked `target` on the draft. */
export function sandboxSetupStageAfterPick(
  record: SandboxSetupDraftStage,
  target: StagedSandboxTarget,
  userId: string | null,
): SandboxSetupDraftStage {
  if (userId === null || sameTarget(target, record.opened))
    return { opened: record.opened, picked: null };
  return { opened: record.opened, picked: { target, userId } };
}

/** Both sides go through the one builder, so their keys serialize in one order. */
function sameTarget(
  left: StagedSandboxTarget,
  right: StagedSandboxTarget,
): boolean {
  return (
    JSON.stringify(stagedTargetToJson(left)) ===
    JSON.stringify(stagedTargetToJson(right))
  );
}

export function sameSandboxSetupStage(
  left: SandboxSetupDraftStage | undefined,
  right: SandboxSetupDraftStage | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (!sameTarget(left.opened, right.opened)) return false;
  if (left.picked === null || right.picked === null)
    return left.picked === right.picked;
  return (
    left.picked.userId === right.picked.userId &&
    sameTarget(left.picked.target, right.picked.target)
  );
}

export function sandboxSetupStageToJson(
  record: SandboxSetupDraftStage,
): DesktopJsonValue {
  return {
    opened: stagedTargetToJson(record.opened),
    picked:
      record.picked === null
        ? null
        : {
            target: stagedTargetToJson(record.picked.target),
            userId: record.picked.userId,
          },
  };
}

