import { createTwoFilesPatch } from "diff";
import type { SandboxSetupVersion } from "./sandbox-setup-account";

export function setupReviewPatch(
  version: SandboxSetupVersion,
  approvedScript: string | undefined,
): string | undefined {
  const base = version.baseVersionId === null ? "" : approvedScript;
  if (base === undefined) return undefined;
  return createTwoFilesPatch(
    "setup",
    "setup",
    base,
    version.content.script,
    "",
    "",
    { context: 0 },
  );
}
