import { useSyncExternalStore } from "react";
import type { SandboxChoice } from "../../tools/sandbox";
import { KeptByDraft } from "../drafts/kept";

/** The sandbox a draft's Send makes. Choosing one creates nothing. */
export interface NewSandboxPick {
  readonly userId: string;
  readonly choice: SandboxChoice;
  /**
   * Set by the first Send and used by every later one, so an answer that got
   * lost never makes a second sandbox.
   */
  readonly requestId: string | null;
  /** The sandbox, once it was made. */
  readonly hostId: string | null;
}

const picks = new KeptByDraft<NewSandboxPick>("lab.sandbox.");

export function readNewSandbox(draftId: string): NewSandboxPick | null {
  return picks.get(draftId);
}

export function keepNewSandbox(draftId: string, pick: NewSandboxPick) {
  picks.set(draftId, pick);
}

export function dropNewSandbox(draftId: string) {
  picks.drop(draftId);
}

export function useNewSandbox(
  draftId: string,
  userId: string | null,
): NewSandboxPick | null {
  const pick = useSyncExternalStore(picks.subscribe, () => picks.get(draftId));
  return pick?.userId === userId ? pick : null;
}
