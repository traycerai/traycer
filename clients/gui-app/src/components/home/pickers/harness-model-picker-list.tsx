import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import type { MaxModeContext } from "@/components/home/data/model-max-mode";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { HarnessModelPickerItem } from "@/components/home/pickers/harness-model-picker-item";
import { ModelRowsState } from "@/components/home/pickers/harness-model-picker-empty";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { wholeRowsAround } from "@/components/home/pickers/whole-model-rows";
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
  readonly query: string;
  readonly onClearQuery: () => void;
  readonly initialTopMostItemIndex: {
    readonly index: number;
    readonly align: "center" | "end" | "start";
    readonly behavior: "auto";
  };
  readonly catalogLoading: boolean;
  readonly catalogError: boolean;
  readonly hostUnavailableLabel: string | null;
  readonly activeProvider: GuiHarnessCatalogEntry | null;
  readonly activeProviderState: ProviderCliState | null;
  readonly localSignInShown: boolean;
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
    listboxId,
    listKey,
    rows,
    hasQuery,
    catalogLoading,
    catalogError,
    hostUnavailableLabel,
    activeProvider,
    activeProviderState,
    localSignInShown,
    onOpenProviderSettings,
    onOpenHostUpdates,
    terminalLoginSurface,
    runTargetHostId,
    onClosePicker,
    onSignInProfile,
    onChooseAccount,
    onRetryModels,
  } = props;

  const stateRow = ModelRowsState({
    catalogLoading,
    catalogError,
    hostUnavailableLabel,
    hasQuery,
    query: props.query,
    onClearQuery: props.onClearQuery,
    activeProvider,
    activeProviderState,
    localSignInShown,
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

  return (
    <ModelRows key={listKey} {...props} label={modelListboxLabel(hasQuery)} />
  );
}

/** A model's row, its own gap included. */
const ROW_REM = 2.25;
/** A provider's heading, over the first of its models. */
const HEADING_REM = 1.75;

function rowAbove(
  rows: ReadonlyArray<HarnessModelRow>,
  index: number,
): HarnessModelRow | null {
  return index === 0 ? null : (rows.at(index - 1) ?? null);
}

function rowHeights(rows: ReadonlyArray<HarnessModelRow>): number[] {
  const rem = Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  );
  return rows.map((row, index) => {
    const headed = providerGroupHeader(row, rowAbove(rows, index));
    return (headed === null ? ROW_REM : ROW_REM + HEADING_REM) * rem;
  });
}

/** The rows, in as much of their box as ends where a row does. */
function ModelRows(
  props: HarnessModelPickerListProps & { readonly label: string },
): ReactNode {
  const {
    activeRowId,
    hiddenModelProviders,
    hoveredRowId,
    idPrefix,
    initialTopMostItemIndex: opensAt,
    label,
    listboxId,
    listRef,
    maxModeContextKind,
    onActive,
    onHover,
    onSelect,
    rows,
    selectedRowId,
  } = props;
  const boxRef = useRef<HTMLDivElement>(null);
  // `null` until the box is measured.
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return undefined;
    const measure = (): void => setRoom(box.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const whole =
    room === null || rows.length === 0
      ? null
      : wholeRowsAround(rowHeights(rows), opensAt.index, room);
  return (
    <div ref={boxRef} className="h-full">
      {room === null ? null : (
        <Virtuoso<undefined>
          // It reads where to open only as it mounts, and a popover still
          // being placed has less room than it opens with.
          key={whole === null ? "all" : whole.first}
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={label}
          className="overscroll-contain"
          style={{ height: whole === null ? "100%" : whole.height }}
          computeItemKey={(index) => rows.at(index)?.id ?? index}
          defaultItemHeight={44}
          increaseViewportBy={120}
          initialItemCount={Math.min(rows.length, 12)}
          initialTopMostItemIndex={
            whole === null
              ? opensAt
              : { index: whole.first, align: "start", behavior: "auto" }
          }
          totalCount={rows.length}
          // eslint-disable-next-line react/no-unstable-nested-components
          itemContent={(index) => {
            const row = rows.at(index);
            if (row === undefined) return null;
            const groupHeader = providerGroupHeader(row, rowAbove(rows, index));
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
                  showCapacity={
                    row.id === activeRowId || row.id === hoveredRowId
                  }
                  maxModeContextKind={maxModeContextKind}
                  onHover={onHover}
                  onActive={onActive}
                  onSelect={onSelect}
                />
              </div>
            );
          }}
        />
      )}
    </div>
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
      <span className="truncate text-ui-xs font-medium text-muted-foreground">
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
