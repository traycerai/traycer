import { useRef, useState } from "react";
import type { EnvironmentSecretsNetworkPolicyView } from "@/hooks/environment/team/use-secret-scoped-access";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  evaluateSecretDomainPatterns,
  toggleSecretDomainPatternSubdomains,
  type EvaluatedSecretDomainPatternList,
} from "@/lib/sandboxes/secret-domain-patterns";

export interface SecretInlineEditorEnvironmentCreateContext {
  readonly environmentLabel: string;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
}

export interface SecretInlineEnvironmentPatternRow {
  readonly id: number;
  readonly value: string;
}

export interface SecretInlineEnvironmentCreateDraft {
  readonly showEnvironmentCreate: boolean;
  readonly limitExpanded: boolean;
  readonly limitsEngaged: boolean;
  readonly patternRows: readonly SecretInlineEnvironmentPatternRow[];
  readonly evaluatedPatterns: EvaluatedSecretDomainPatternList;
  readonly resolvedPatterns: readonly string[];
  readonly limitsInvalid: boolean;
  readonly toggleLimitDomains: () => void;
  readonly removeLimits: () => void;
  readonly addPatternRow: () => void;
  readonly changePatternValue: (id: number, value: string) => void;
  readonly togglePatternSubdomains: (id: number, checked: boolean) => void;
  readonly removePatternRow: (id: number) => void;
  readonly resetEnvironmentDraft: () => void;
  readonly environmentHasDraft: boolean;
  readonly focusRowId: number | null;
}

function buildInitialPatternRows(): readonly SecretInlineEnvironmentPatternRow[] {
  return [{ id: 1, value: "" }];
}

export function useSecretInlineEnvironmentCreateDraft(
  environment: SecretInlineEditorEnvironmentCreateContext | null,
): SecretInlineEnvironmentCreateDraft {
  const [limitExpanded, setLimitExpanded] = useState(false);
  const [limitsEngaged, setLimitsEngaged] = useState(false);
  const [rows, setRows] = useState<
    readonly SecretInlineEnvironmentPatternRow[]
  >(buildInitialPatternRows);
  const nextIdRef = useRef(2);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);

  const showEnvironmentCreate = environment !== null;
  const rowValues = rows.map((row) => row.value);
  const evaluatedPatterns = evaluateSecretDomainPatterns(rowValues);
  const resolvedPatterns =
    showEnvironmentCreate && limitsEngaged
      ? evaluatedPatterns.canonicalPatterns
      : [];

  const limitsInvalid =
    limitsEngaged &&
    (evaluatedPatterns.hasErrors ||
      evaluatedPatterns.canonicalPatterns.length === 0);

  const environmentHasDraft =
    limitsEngaged || rowValues.some((v) => v.trim() !== "");

  const resetEnvironmentDraft = (): void => {
    setLimitExpanded(false);
    setLimitsEngaged(false);
    setRows(buildInitialPatternRows());
    nextIdRef.current = 2;
    setFocusRowId(null);
  };

  const toggleLimitDomains = (): void => {
    setLimitExpanded((open) => {
      const nextOpen = !open;
      if (nextOpen) {
        setLimitsEngaged(true);
        setFocusRowId(rows[0]?.id ?? 1);
      }
      return nextOpen;
    });
  };

  const removeLimits = (): void => {
    setLimitExpanded(false);
    setLimitsEngaged(false);
    setRows(buildInitialPatternRows());
    nextIdRef.current = 2;
    setFocusRowId(null);
  };

  const addPatternRow = (): void => {
    if (rows.length >= MAX_SECRET_DOMAIN_PATTERNS) return;
    setLimitsEngaged(true);
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    setRows((prev) => [...prev, { id, value: "" }]);
    setFocusRowId(id);
  };

  const changePatternValue = (id: number, value: string): void => {
    if (value.trim().length > 0) {
      setLimitsEngaged(true);
    }
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, value } : row)),
    );
  };

  const togglePatternSubdomains = (id: number, checked: boolean): void => {
    setLimitsEngaged(true);
    setRows((prev) =>
      prev.map((row) =>
        row.id === id
          ? {
              ...row,
              value: toggleSecretDomainPatternSubdomains(row.value, checked),
            }
          : row,
      ),
    );
  };

  const removePatternRow = (id: number): void => {
    setRows((prev) => {
      if (prev.length <= 1) return buildInitialPatternRows();
      return prev.filter((row) => row.id !== id);
    });
  };

  return {
    showEnvironmentCreate,
    limitExpanded,
    limitsEngaged,
    patternRows: rows,
    evaluatedPatterns,
    resolvedPatterns,
    limitsInvalid,
    toggleLimitDomains,
    removeLimits,
    addPatternRow,
    changePatternValue,
    togglePatternSubdomains,
    removePatternRow,
    resetEnvironmentDraft,
    environmentHasDraft,
    focusRowId,
  };
}
