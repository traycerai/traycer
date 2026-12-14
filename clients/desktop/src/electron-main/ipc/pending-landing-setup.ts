import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  parseSetupOriginField,
  type SandboxSetupDraftOrigin,
} from "@/lib/sandboxes/sandbox-setup-origin";
import { parseSandboxSetupStage } from "@/lib/sandboxes/sandbox-setup-stage-parse";
import type { SandboxSetupDraftStage } from "@/lib/sandboxes/sandbox-setup-draft-stage";
import {
  sandboxSetupFixFileSchema,
  type SandboxSetupFixFile,
} from "@/lib/sandboxes/sandbox-setup-fix-file-schema";
import { pendingLandingTargetValid } from "@/lib/sandboxes/pending-landing-return-record";

interface PendingLandingSetup {
  readonly sandboxSetupOrigin?: SandboxSetupDraftOrigin;
  readonly sandboxSetupStage?: SandboxSetupDraftStage;
  readonly sandboxSetupFixFile?: SandboxSetupFixFile;
}

/** Reject a supplied setup field if the renderer would drop or normalize it. */
export function pendingLandingSetup(
  raw: Readonly<Record<string, unknown>>,
): PendingLandingSetup | null {
  const origin = Object.hasOwn(raw, "sandboxSetupOrigin")
    ? parseSetupOriginField(raw.sandboxSetupOrigin).sandboxSetupOrigin
    : undefined;
  if (
    Object.hasOwn(raw, "sandboxSetupOrigin") &&
    (origin === undefined ||
      !jsonValuesEqual(origin, raw.sandboxSetupOrigin) ||
      [
        origin.hostId,
        origin.epicId,
        origin.environmentId,
        origin.repository.owner,
        origin.repository.repo,
      ].some((part) => part.trim().length === 0))
  )
    return null;
  const stage = Object.hasOwn(raw, "sandboxSetupStage")
    ? parseSandboxSetupStage(raw.sandboxSetupStage)
    : undefined;
  if (
    stage === null ||
    (stage !== undefined &&
      (!jsonValuesEqual(stage, raw.sandboxSetupStage) ||
        !pendingLandingTargetValid(stage.opened) ||
        (stage.picked !== null &&
          (stage.picked.userId.trim().length === 0 ||
            !pendingLandingTargetValid(stage.picked.target)))))
  )
    return null;
  const fix = Object.hasOwn(raw, "sandboxSetupFixFile")
    ? sandboxSetupFixFileSchema.safeParse(raw.sandboxSetupFixFile)
    : undefined;
  if (
    fix !== undefined &&
    (!fix.success ||
      !jsonValuesEqual(fix.data, raw.sandboxSetupFixFile) ||
      Object.values(fix.data).some((part) => part.trim().length === 0))
  )
    return null;
  return {
    ...(origin === undefined ? {} : { sandboxSetupOrigin: origin }),
    ...(stage === undefined ? {} : { sandboxSetupStage: stage }),
    ...(fix === undefined || !fix.success
      ? {}
      : { sandboxSetupFixFile: fix.data }),
  };
}
