import { use } from "react";
import { SandboxSetupSelectedContext } from "./sandbox-setup-transcript-context";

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
 * host has reported that version selected. An older host never does.
 */
export function useSandboxSetupToolsHere(
  versionId: string,
): SandboxSetupToolsHere | null {
  const selected = use(SandboxSetupSelectedContext);
  return selected?.versionId === versionId ? selected : null;
}
