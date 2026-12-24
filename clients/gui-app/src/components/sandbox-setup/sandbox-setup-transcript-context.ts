import { createContext } from "react";
import type { ReactNode } from "react";
import type { SandboxSetupSelected } from "@traycer/protocol/host/sandbox-setup";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";

export interface SandboxSetupTranscript {
  readonly cards: (failedRepositories: ReadonlySet<string>) => ReactNode;
  readonly binding: WorktreeBinding | null;
}

export const SandboxSetupTranscriptContext =
  createContext<SandboxSetupTranscript | null>(null);

/**
 * What this chat's host reports it has selected. Apart from the transcript,
 * which is `null` without a card: a saved setup's line outlives its card.
 */
export const SandboxSetupSelectedContext =
  createContext<SandboxSetupSelected | null>(null);
