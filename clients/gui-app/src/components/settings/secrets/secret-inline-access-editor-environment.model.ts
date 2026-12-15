import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";
import { describePreviewSecretDomainReach } from "@/lib/sandboxes/secret-request-environment-reach";

export interface DraftPatternRow {
  readonly id: number;
  readonly value: string;
}

/**
 * `nextId` only grows for the editor's lifetime, so a removed or replaced
 * row's id is never handed to another row.
 */
export interface DraftPatternRows {
  readonly rows: readonly DraftPatternRow[];
  readonly nextId: number;
}

/** No saved patterns drafts one empty row. */
export function draftPatternRowsFromSaved(
  savedPatterns: readonly string[],
  firstId: number,
): DraftPatternRows {
  const values = savedPatterns.length === 0 ? [""] : savedPatterns;
  return {
    rows: values.map((value, index) => ({ id: firstId + index, value })),
    nextId: firstId + values.length,
  };
}

export function appendDraftPatternRow(
  draft: DraftPatternRows,
): DraftPatternRows {
  return {
    rows: [...draft.rows, { id: draft.nextId, value: "" }],
    nextId: draft.nextId + 1,
  };
}

export interface SecretInlineAccessEnvironmentContext {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded: boolean;
}

export function resolveEnvironmentAccessContext(input: {
  readonly configurationName: string;
  readonly networkPolicy:
    | EnvironmentSecretsNetworkPolicyView
    | null
    | undefined;
  readonly capabilitiesLoaded: boolean | undefined;
  readonly isLoadingAccess: boolean;
}): SecretInlineAccessEnvironmentContext {
  return {
    environmentLabel: input.configurationName,
    networkPolicy: input.networkPolicy ?? null,
    capabilitiesLoaded: input.capabilitiesLoaded ?? !input.isLoadingAccess,
  };
}

export function environmentRestrictionHint(environmentLabel: string): string {
  return `These limits apply to every sandbox in ${environmentLabel}.`;
}

export function environmentDraftReachSummary(input: {
  readonly patterns: readonly string[];
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded: boolean;
}): string {
  // Warn mode can permit destinations off the published list even when that
  // list is empty, which the shared preview copy reads as enforce-only.
  if (
    input.patterns.length === 0 &&
    input.capabilitiesLoaded &&
    input.networkPolicy?.mode === "warn"
  ) {
    return `Without a domain limit, ${input.environmentLabel} may permit destinations beyond the published list.`;
  }
  return describePreviewSecretDomainReach(input);
}

export function environmentWidenPending(input: {
  readonly environmentDomainLimits: boolean;
  readonly savedPatterns: readonly string[];
  readonly canonicalPatterns: readonly string[];
  readonly hasErrors: boolean;
}): boolean {
  return (
    input.environmentDomainLimits &&
    !input.hasErrors &&
    input.savedPatterns.length > 0 &&
    input.canonicalPatterns.length === 0
  );
}

export function saveHostIdForAccessDraft(input: {
  readonly environmentDomainLimits: boolean;
  readonly canonicalPatterns: readonly string[];
  readonly effectiveHostId: string | null;
}): string | null {
  if (input.environmentDomainLimits) {
    return null;
  }
  if (input.canonicalPatterns.length === 0) {
    return null;
  }
  return input.effectiveHostId;
}
