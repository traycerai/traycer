import { createContext, useContext } from "react";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  modelMatchesPattern,
  resolveModelFamilyAgainstCatalog,
  type TierCandidate,
} from "@traycer/protocol/host/fallback-policy";
import type { HarnessId } from "@traycer/protocol/host/agent/shared";
import { effortLabel } from "./routing-copy";

/** One provider's list as far as the answering computer has read it. */
export interface RoutingCatalog {
  readonly models: readonly GuiAgentModelOption[];
  /** An account has yet to answer, so more models may arrive. */
  readonly pending: boolean;
  /** Every account answered, so what is not listed is not there. */
  readonly complete: boolean;
}

export type RoutingCatalogs = ReadonlyMap<HarnessId, RoutingCatalog>;

export const NO_CATALOGS: RoutingCatalogs = new Map();

export const RoutingCatalogsContext =
  createContext<RoutingCatalogs>(NO_CATALOGS);

/** Every list read so far, for a caller that names rows of several providers. */
export function useRoutingCatalogs(): RoutingCatalogs {
  return useContext(RoutingCatalogsContext);
}

/** The answering computer's list for `harnessId`; `null` until it has one. */
export function useRoutingCatalog(harnessId: HarnessId): RoutingCatalog | null {
  return useRoutingCatalogs().get(harnessId) ?? null;
}

export function modelsIn(
  catalogs: RoutingCatalogs,
  harnessId: HarnessId,
): readonly GuiAgentModelOption[] | null {
  return catalogs.get(harnessId)?.models ?? null;
}

/** The models the answering computer lists for `harnessId`; `null` until known. */
export function useRoutingModels(
  harnessId: HarnessId,
): readonly GuiAgentModelOption[] | null {
  return modelsIn(useRoutingCatalogs(), harnessId);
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
 * The level of `model` that a stored one runs at: itself where the model offers
 * it, else the model's default. A model not listed yet keeps what is stored.
 */
export function offeredEffort(
  stored: string | null,
  model: GuiAgentModelOption | null,
): string | null {
  if (model === null) return stored;
  if (model.supportedReasoningEfforts.some((option) => option.id === stored))
    return stored;
  return model.defaultReasoningEffort ?? null;
}

/**
 * The effort a row runs at, read from the first model it reaches. `null` when
 * nothing says what that is.
 */
export function rowEffort(
  candidate: TierCandidate,
  models: readonly GuiAgentModelOption[] | null,
): string | null {
  const first =
    models === null ? null : (rowModels(candidate, models).at(0) ?? null);
  const effort = offeredEffort(candidate.reasoningEffort, first);
  return effort === null ? null : effortLabel(effort, first);
}
