import { createContext } from "react";
import type { ReactNode } from "react";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import type { SandboxSetupToolSwitch } from "@traycer/protocol/host/sandbox-setup";

export interface SandboxSetupTranscript {
  readonly cards:
    | ((failedRepositories: ReadonlySet<string>) => ReactNode)
    | null;
  readonly binding: WorktreeBinding | null;
  readonly atTail: boolean;
  readonly toolSwitches: readonly SandboxSetupToolSwitch[];
}

export const SandboxSetupTranscriptContext =
  createContext<SandboxSetupTranscript | null>(null);
