import { createContext, useContext } from "react";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  modelMatchesPattern,
  resolveModelFamilyAgainstCatalog,
  type TierCandidate,
} from "@traycer/protocol/host/fallback-policy";
import type { HarnessId } from "@traycer/protocol/host/agent/shared";
import { effortLabel } from "./routing-copy";

export type RoutingCatalogs = ReadonlyMap<
  HarnessId,
  readonly GuiAgentModelOption[]
>;

export const NO_CATALOGS: RoutingCatalogs = new Map();

export const RoutingCatalogsContext =
  createContext<RoutingCatalogs>(NO_CATALOGS);

/** Every list read so far, for a caller that names rows of several providers. */
export function useRoutingCatalogs(): RoutingCatalogs {
  return useContext(RoutingCatalogsContext);
}

/** The models the answering computer lists for `harnessId`; `null` until known. */
export function useRoutingModels(
  harnessId: HarnessId,
): readonly GuiAgentModelOption[] | null {
  return useRoutingCatalogs().get(harnessId) ?? null;
}

/** Whether a row is a pattern; a row without `*` names one model. */
export function isPatternRow(candidate: TierCandidate): boolean {
  return candidate.modelFamily.includes("*");
}

/** The models a row reaches, in the order they are tried. */
export function rowModels(
  candidate: TierCandidate,
  models: readonly GuiAgentModelOption[],
): readonly GuiAgentModelOption[] {
  if (!isPatternRow(candidate)) {
    const model = models.find((option) =>
      modelMatchesPattern(candidate.modelFamily, option),
    );
    return model === undefined ? [] : [model];
  }
  return resolveModelFamilyAgainstCatalog(
    models,
    candidate.modelFamily,
  ).flatMap((slug) => models.filter((option) => option.slug === slug));
}

/** A row as the page names it: the model's own name, or the pattern itself. */
export function rowLabel(
  candidate: TierCandidate,
  models: readonly GuiAgentModelOption[] | null,
): string {
  if (isPatternRow(candidate) || models === null) return candidate.modelFamily;
  return rowModels(candidate, models).at(0)?.label ?? candidate.modelFamily;
}

/**
 * The effort a row runs at: its stored level, or with none stored the first
 * model's own default. `null` when no list says what that is.
 */
export function rowEffort(
  candidate: TierCandidate,
  models: readonly GuiAgentModelOption[] | null,
): string | null {
  const first =
    models === null ? null : (rowModels(candidate, models).at(0) ?? null);
  if (candidate.reasoningEffort !== null)
    return effortLabel(candidate.reasoningEffort, first);
  const fallback = first?.defaultReasoningEffort;
  if (fallback === undefined || fallback === null) return null;
  return effortLabel(fallback, first);
}
