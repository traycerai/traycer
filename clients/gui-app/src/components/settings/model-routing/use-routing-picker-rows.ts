import { useMemo } from "react";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import {
  buildHarnessModelRows,
  createModelRowSearchIndex,
  filterModelRows,
  flattenModelRowSections,
  sectionModelRowsByProviderRank,
  type HarnessModelRow,
} from "@/components/home/data/harness-model-search";
import type { HarnessOption } from "@/components/home/data/landing-options";
import {
  isModelPattern,
  matchedModels,
} from "@/components/settings/model-routing/routing-pattern";
import type { ProviderModels } from "@/components/settings/model-routing/use-provider-models";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { isClaudeDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import { withoutHiddenModelProviderRows } from "@/lib/providers/provider-hidden-model-providers";

const NO_ROWS: ReadonlyArray<HarnessModelRow> = [];

export interface RoutingPickerRows {
  readonly activeProvider: GuiHarnessCatalogEntry | null;
  /** Every model listed, including the ones the picker leaves out. */
  readonly allRows: ReadonlyArray<HarnessModelRow>;
  readonly visibleRows: ReadonlyArray<HarnessModelRow>;
  readonly activeRow: HarnessModelRow | null;
  readonly selectedRowId: string;
  /** The draft's model, when the draft is one model of the provider shown. */
  readonly pickedModel: GuiAgentModelOption | null;
  /** Every account has answered. */
  readonly listComplete: boolean;
}

/** The "One model" list: the shared picker's rows over the merged models. */
export function useRoutingPickerRows(input: {
  readonly harness: HarnessOption | null;
  readonly list: ProviderModels;
  readonly draft: TierCandidate | null;
  readonly query: string;
  readonly activeRowId: string;
  readonly hiddenModelProviders: ReadonlySet<string>;
}): RoutingPickerRows {
  const { harness, list, draft, query, activeRowId, hiddenModelProviders } =
    input;
  const checking = !list.loaded || list.accountsPending > 0;
  const activeProvider = useMemo(
    () =>
      harness === null
        ? null
        : {
            ...harness,
            models: [...list.models],
            modelsLoading:
              list.models.length === 0 && list.error === null && checking,
            modelsError: list.error === null ? null : { message: list.error },
          },
    [harness, list.models, list.error, checking],
  );
  const pickedModel =
    draft === null ||
    draft.harnessId !== harness?.id ||
    isModelPattern(draft.modelFamily)
      ? null
      : (matchedModels(list.models, draft.modelFamily).at(0) ?? null);
  const allRows = useMemo(
    () =>
      activeProvider === null
        ? NO_ROWS
        : buildHarnessModelRows(activeProvider, activeProvider.models),
    [activeProvider],
  );
  const selectedRowId =
    allRows.find((row) => row.value === pickedModel?.slug)?.id ?? "";
  const providerRows = useMemo(
    () =>
      withoutHiddenModelProviderRows(
        allRows.filter(
          (row) => !isClaudeDefaultModel(row.harnessId, row.value),
        ),
        hiddenModelProviders,
        selectedRowId,
      ),
    [allRows, hiddenModelProviders, selectedRowId],
  );
  const searchIndex = useMemo(
    () => createModelRowSearchIndex(providerRows),
    [providerRows],
  );
  const visibleRows = useMemo(
    () =>
      query.trim() === ""
        ? providerRows
        : flattenModelRowSections(
            sectionModelRowsByProviderRank(
              filterModelRows(providerRows, searchIndex, query),
            ),
          ),
    [providerRows, searchIndex, query],
  );
  const activeRow =
    visibleRows.find((row) => row.id === activeRowId) ??
    visibleRows.find((row) => row.id === selectedRowId) ??
    visibleRows.at(0) ??
    null;

  return {
    activeProvider,
    allRows,
    visibleRows,
    activeRow,
    selectedRowId,
    pickedModel,
    listComplete: !checking && list.error === null,
  };
}
