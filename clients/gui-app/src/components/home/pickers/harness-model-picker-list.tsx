import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  Virtuoso,
  type FlatIndexLocationWithAlign,
  type VirtuosoHandle,
} from "react-virtuoso";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import type { MaxModeContext } from "@/components/home/data/model-max-mode";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { HarnessModelPickerItem } from "@/components/home/pickers/harness-model-picker-item";
import { ModelRowsState } from "@/components/home/pickers/harness-model-picker-empty";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { ReactNode, RefObject } from "react";
import { Badge } from "@/components/ui/badge";

interface HarnessModelPickerListProps {
  readonly idPrefix: string;
  readonly listboxId: string;
  readonly listRef: RefObject<VirtuosoHandle | null>;
  readonly listKey: string;
  readonly rows: ReadonlyArray<HarnessModelRow>;
  readonly maxModeContextKind: MaxModeContext["kind"];
  readonly selectedRowId: string;
  readonly activeRowId: string;
  readonly hoveredRowId: string;
  readonly hasQuery: boolean;
  readonly initialTopMostItemIndex: FlatIndexLocationWithAlign;
  readonly catalogLoading: boolean;
  readonly catalogError: boolean;
  readonly hostUnavailableLabel: string | null;
  readonly activeProvider: GuiHarnessCatalogEntry | null;
  readonly activeProviderState: ProviderCliState | null;
  readonly localSignInShown: boolean;
  readonly managedProfile: boolean;
  /**
   * Model provider ids turned off in Settings. A hidden provider's group is
   * listed only while the selected model is in it, and its header says so.
   */
  readonly hiddenModelProviders: ReadonlySet<string>;
  readonly onHover: (rowId: string) => void;
  readonly onActive: (rowId: string) => void;
  readonly onSelect: (row: HarnessModelRow) => void;
  readonly onOpenProviderSettings: (focusTab: string) => void;
  readonly onOpenHostUpdates: () => void;
  readonly terminalLoginSurface: ProviderTerminalLoginSurface | null;
  readonly runTargetHostId: string | null;
  readonly onClosePicker: () => void;
  readonly onSignInProfile: (() => void) | null;
  readonly onChooseAccount: (() => void) | null;
  readonly onRetryModels: (() => void) | null;
}

export function HarnessModelPickerList(
  props: HarnessModelPickerListProps,
): ReactNode {
  const {
    idPrefix,
    listboxId,
    listRef,
    listKey,
    rows,
    maxModeContextKind,
    selectedRowId,
    activeRowId,
    hoveredRowId,
    hasQuery,
    initialTopMostItemIndex,
    catalogLoading,
    catalogError,
    hostUnavailableLabel,
    activeProvider,
    activeProviderState,
    localSignInShown,
    hiddenModelProviders,
    onHover,
    onActive,
    onSelect,
    onOpenProviderSettings,
    onOpenHostUpdates,
    terminalLoginSurface,
    runTargetHostId,
    onClosePicker,
    onSignInProfile,
    onChooseAccount,
    onRetryModels,
  } = props;

  const uiFontSize = useSettingsStore((state) => state.uiFontSize);
  const stateRow = ModelRowsState({
    catalogLoading,
    catalogError,
    hostUnavailableLabel,
    hasQuery,
    activeProvider,
    activeProviderState,
    localSignInShown,
    managedProfile: props.managedProfile,
    rowsCount: rows.length,
    onOpenProviderSettings,
    onOpenHostUpdates,
    terminalLoginSurface,
    runTargetHostId,
    onClosePicker,
    onSignInProfile,
    onChooseAccount,
    onRetryModels,
  });

  if (stateRow !== null) {
    return (
      <div
        id={listboxId}
        role="listbox"
        aria-label={modelListboxLabel(hasQuery)}
        className="h-full overflow-y-auto overscroll-contain p-1"
      >
        {stateRow}
      </div>
    );
  }

  // Late size reports can leave the initial scroll at its estimate.
  // A model takes 2.25rem (leading-5, py-1.5 and the outer py-0.5).
  // Headings add 0.75rem of padding and an overline or a taller Hidden badge.
  const heightEstimates = rows.map((row, index) => {
    const previous = index > 0 ? rows.at(index - 1) : null;
    if (providerGroupHeader(row, previous ?? null) === null) {
      return 2.25 * uiFontSize;
    }
    const hidden =
      row.providerGroupId !== null &&
      hiddenModelProviders.has(row.providerGroupId);
    return (2.25 + (hidden ? 1.75 : 1.625)) * uiFontSize;
  });

  return (
    <Virtuoso<undefined>
      key={listKey}
      ref={listRef}
      id={listboxId}
      role="listbox"
      aria-label={modelListboxLabel(hasQuery)}
      className="h-full overscroll-contain"
      computeItemKey={(index) => rows.at(index)?.id ?? index}
      heightEstimates={heightEstimates}
      increaseViewportBy={120}
      initialItemCount={Math.min(rows.length, 12)}
      // A centering request hides the list until scrolling settles, even at the top.
      initialTopMostItemIndex={
        initialTopMostItemIndex.index === 0 ? 0 : initialTopMostItemIndex
      }
      totalCount={rows.length}
      // eslint-disable-next-line react/no-unstable-nested-components
      itemContent={(index) => {
        const row = rows.at(index);
        if (row === undefined) return null;
        const previous = index > 0 ? rows.at(index - 1) : null;
        const groupHeader = providerGroupHeader(row, previous ?? null);
        return (
          <div className="px-1 py-0.5">
            {groupHeader === null ? null : (
              <ProviderGroupHeader
                label={groupHeader}
                hidden={
                  row.providerGroupId !== null &&
                  hiddenModelProviders.has(row.providerGroupId)
                }
              />
            )}
            <HarnessModelPickerItem
              idPrefix={idPrefix}
              row={row}
              selected={row.id === selectedRowId}
              active={row.id === activeRowId}
              showCapacity={row.id === activeRowId || row.id === hoveredRowId}
              maxModeContextKind={maxModeContextKind}
              onHover={onHover}
              onActive={onActive}
              onSelect={onSelect}
            />
          </div>
        );
      }}
    />
  );
}

function modelListboxLabel(hasQuery: boolean): string {
  if (hasQuery) return "Model search results";
  return "Provider models";
}

/**
 * Provider label to render above `row`, or `null` when no header belongs here.
 * Headers appear in both browse and (harness-scoped) search results, at the
 * boundary where a row's provider group (keyed by the stable `providerGroupId`,
 * not the display label) differs from the row above it - so each contiguous
 * OpenCode provider run gets exactly one header. Two providers sharing a
 * display name still get separate headers because the boundary uses the stable
 * provider id. Non-grouped harnesses carry `providerGroupId === null` and never
 * show one.
 */
function providerGroupHeader(
  row: HarnessModelRow,
  previous: HarnessModelRow | null,
): string | null {
  if (row.providerGroupId === null) return null;
  if (previous !== null && previous.providerGroupId === row.providerGroupId) {
    return null;
  }
  return row.providerGroupLabel;
}

function ProviderGroupHeader(props: {
  readonly label: string;
  readonly hidden: boolean;
}): ReactNode {
  return (
    <div
      role="presentation"
      className="flex items-center gap-1.5 px-2 pb-1 pt-2"
    >
      <span className="truncate text-overline font-medium uppercase text-muted-foreground/70">
        {props.label}
      </span>
      {props.hidden ? (
        <Badge variant="muted" size="xs">
          Hidden
        </Badge>
      ) : null}
    </div>
  );
}
