import type {
  StagedSandbox,
  StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

// A re-pick of the same New row keeps the target, including its generated name.
const suggestions = new WeakSet<StagedSandboxTarget>();
// Suggestions a draft was typed on. They keep their size and price from then
// on, and still give way to this computer until the person picks or starts one.
const typedSuggestions = new WeakSet<StagedSandboxTarget>();

export function confirmSandboxPick(target: StagedSandboxTarget): void {
  suggestions.delete(target);
  typedSuggestions.delete(target);
}

export function holdForDraft(target: StagedSandboxTarget): void {
  suggestions.delete(target);
  typedSuggestions.add(target);
}

export function yieldsToThisComputer(stage: StagedSandbox): boolean {
  return (
    stage.phase === "staged" &&
    stage.clientRequestId === null &&
    stage.draftStart !== true &&
    !stage.openTerminal &&
    !stage.sendTaken &&
    typedSuggestions.has(stage.target)
  );
}

export function suggestionIsEditable(stage: StagedSandbox): boolean {
  return (
    stage.phase === "staged" &&
    stage.clientRequestId === null &&
    !stage.sendTaken &&
    suggestions.has(stage.target)
  );
}

/** Marks a target the app offered: `typed` once a draft was typed on it. */
export function markSuggestion(
  target: StagedSandboxTarget,
  typed: boolean,
): void {
  (typed ? typedSuggestions : suggestions).add(target);
}
