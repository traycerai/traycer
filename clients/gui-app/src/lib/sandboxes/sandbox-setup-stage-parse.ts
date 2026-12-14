import { isRecord } from "@/lib/editor/prosemirror-json";
import { parseStagedTarget } from "./returned-sandbox-target";
import type { SandboxSetupDraftStage } from "./sandbox-setup-draft-stage";

/** Rebuilds a saved record field by field: storage is untrusted. */
export function parseSandboxSetupStage(
  value: unknown,
): SandboxSetupDraftStage | null {
  if (!isRecord(value)) return null;
  const opened = parseStagedTarget(value.opened);
  if (opened?.kind !== "new") return null;
  const picked = value.picked;
  if (!isRecord(picked) || typeof picked.userId !== "string")
    return { opened, picked: null };
  const target = parseStagedTarget(picked.target);
  return {
    opened,
    picked: target === null ? null : { target, userId: picked.userId },
  };
}
