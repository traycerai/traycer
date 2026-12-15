import { useCallback, useState } from "react";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  evaluateSecretDomainPatterns,
  toggleSecretDomainPatternSubdomains,
  type EvaluatedSecretDomainPatternList,
} from "@/lib/sandboxes/secret-domain-patterns";

export interface DomainPatternRow {
  readonly id: number;
  readonly value: string;
}

/** A key's domain limits while they are typed, for Add and for Domain limits. */
export interface DomainPatternRowsDraft {
  readonly rows: readonly DomainPatternRow[];
  readonly evaluated: EvaluatedSecretDomainPatternList;
  /** A row is empty or invalid, so the limits cannot be saved yet. */
  readonly incomplete: boolean;
  readonly focusRowId: number | null;
  readonly add: () => void;
  readonly remove: (id: number) => void;
  readonly change: (id: number, value: string) => void;
  readonly toggleSubdomains: (id: number, checked: boolean) => void;
  readonly reset: (values: readonly string[]) => void;
}

interface DomainPatternRowsState {
  /** Ids only grow, so a removed row's id is never handed to another row. */
  readonly nextId: number;
  readonly rows: readonly DomainPatternRow[];
  readonly focusRowId: number | null;
}

function editRow(
  state: DomainPatternRowsState,
  id: number,
  next: (value: string) => string,
): DomainPatternRowsState {
  return {
    ...state,
    rows: state.rows.map((row) =>
      row.id === id ? { id, value: next(row.value) } : row,
    ),
  };
}

/** Each action only updates state, so it keeps its identity across renders. */
export function useDomainPatternRows(
  initial: readonly string[],
): DomainPatternRowsDraft {
  const [state, setState] = useState<DomainPatternRowsState>(() => ({
    nextId: initial.length + 1,
    rows: initial.map((value, index) => ({ id: index + 1, value })),
    focusRowId: null,
  }));
  const add = useCallback((): void => {
    setState((prior) =>
      prior.rows.length >= MAX_SECRET_DOMAIN_PATTERNS
        ? prior
        : {
            nextId: prior.nextId + 1,
            rows: [...prior.rows, { id: prior.nextId, value: "" }],
            focusRowId: prior.nextId,
          },
    );
  }, []);
  const remove = useCallback((id: number): void => {
    setState((prior) => ({
      ...prior,
      rows: prior.rows.filter((row) => row.id !== id),
      focusRowId: null,
    }));
  }, []);
  const change = useCallback((id: number, value: string): void => {
    setState((prior) => editRow(prior, id, () => value));
  }, []);
  const toggleSubdomains = useCallback((id: number, checked: boolean): void => {
    setState((prior) =>
      editRow(prior, id, (value) =>
        toggleSecretDomainPatternSubdomains(value, checked),
      ),
    );
  }, []);
  const reset = useCallback((values: readonly string[]): void => {
    setState((prior) => ({
      nextId: prior.nextId + values.length,
      rows: values.map((value, index) => ({ id: prior.nextId + index, value })),
      focusRowId: null,
    }));
  }, []);
  const evaluated = evaluateSecretDomainPatterns(
    state.rows.map((row) => row.value),
  );
  return {
    rows: state.rows,
    evaluated,
    incomplete: evaluated.hasErrors || evaluated.hasEmptyRows,
    focusRowId: state.focusRowId,
    add,
    remove,
    change,
    toggleSubdomains,
    reset,
  };
}
