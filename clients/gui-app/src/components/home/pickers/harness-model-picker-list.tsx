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
import { useCallback, type ReactNode, type RefObject } from "react";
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

  // Virtuoso initially mounts a slice starting at the selected row. Only
  // reveal a short list early once every option is mounted and fits.
  const revealIfFits = useCallback(
    (first: HTMLDivElement | null) => {
      const list = first?.closest('[role="listbox"]');
      if (
        !list ||
        list.querySelectorAll('[role="option"]').length !== rows.length ||
        list.clientHeight === 0 ||
        list.scrollHeight > list.clientHeight
      )
        return;
      list.setAttribute("data-models-fit", "");
      return () => list.removeAttribute("data-models-fit");
    },
    [rows.length],
  );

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

  const initialCount = Math.min(rows.length, 12);
  const startsAtTop = initialTopMostItemIndex.index === 0;
  return (
    <Virtuoso<undefined>
      key={listKey}
      ref={listRef}
      id={listboxId}
      role="listbox"
      aria-label={modelListboxLabel(hasQuery)}
      className="h-full overscroll-contain"
      computeItemKey={(index) => rows.at(index)?.id ?? index}
      defaultItemHeight={44}
      increaseViewportBy={120}
      initialItemCount={initialCount}
      // Centering even the first row hides the list until a no-op scroll settles.
      initialTopMostItemIndex={startsAtTop ? 0 : initialTopMostItemIndex}
      totalCount={rows.length}
      // eslint-disable-next-line react/no-unstable-nested-components
      itemContent={(index) => {
        const row = rows.at(index);
        if (row === undefined) return null;
        const previous = index > 0 ? rows.at(index - 1) : null;
        const groupHeader = providerGroupHeader(row, previous ?? null);
        return (
          <div
            ref={
              index === 0 && !startsAtTop && initialCount === rows.length
                ? revealIfFits
                : undefined
            }
            className="px-1 py-0.5 [[data-models-fit]_&]:visible"
          >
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
