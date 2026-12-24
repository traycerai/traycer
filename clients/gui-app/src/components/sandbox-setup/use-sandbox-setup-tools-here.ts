import { use } from "react";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { SandboxSetupSettings } from "./sandbox-setup-account";
import { SandboxSetupTranscriptContext } from "./sandbox-setup-transcript-context";

/** Since when this chat's sandbox has a setup's tools, and what that changed. */
export interface SandboxSetupToolsHere {
  readonly switchedAt: number;
  /** Empty when it had every one of them already. */
  readonly changes: readonly {
    readonly tool: string;
    readonly previous: string | null;
    readonly current: string | null;
  }[];
}

/**
 * Whether this chat's sandbox has the tools of `versionId`: `null` until its
 * host has reported them.
 *
 * A host's report names no version. It is this version's when the version is
 * both the saved one and the one in use, and the report is later than its
 * approval and than the first image made for it.
 */
export function useSandboxSetupToolsHere(input: {
  readonly versionId: string;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
}): SandboxSetupToolsHere | null {
  const { versionId, builds } = input;
  const { approved, running } = input.settings;
  const switches = use(SandboxSetupTranscriptContext)?.toolSwitches ?? [];
  if (approved?.versionId !== versionId || running?.versionId !== versionId)
    return null;
  const readyAt = builds.flatMap((build) =>
    build.versionId === versionId &&
    build.approvalNumber === approved.approvalNumber &&
    (build.state === "built" || build.state === "nothing-new") &&
    build.endedAt !== null
      ? [build.endedAt]
      : [],
  );
  if (readyAt.length === 0) return null;
  const since = Math.max(Date.parse(approved.approvedAt), Math.min(...readyAt));
  const latest = switches
    .filter(({ createdAt }) => createdAt >= since)
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .at(0);
  return latest === undefined
    ? null
    : { switchedAt: latest.createdAt, changes: latest.changes };
}
