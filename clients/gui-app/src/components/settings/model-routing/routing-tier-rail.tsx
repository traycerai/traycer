import { useId, useRef, type ReactNode } from "react";
import { Plus, Search, X } from "lucide-react";
import { settingsRailRowClassName } from "@/components/settings/settings-rail-row";
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEscapeClearsSearch } from "@/hooks/ui/use-escape-clears-search";
import { cn } from "@/lib/utils";
import { tierDisplayName, type RoutingTier } from "./routing-draft";
import { modelsIn, rowLabel, useRoutingCatalogs } from "./routing-catalogs";
import {
  REORDER_HINT,
  reorderOnKey,
  useRoutingSortRow,
} from "./routing-sort-row";
import { RoutingSortable } from "./routing-sortable";

/** A tier list this long gets a search box. */
const SEARCH_ABOVE = 8;

interface RailEntry {
  readonly tier: RoutingTier;
  /** Its place among every tier, which a search does not change. */
  readonly index: number;
  readonly models: readonly string[];
}

function RailRow(props: {
  readonly entry: RailEntry;
  readonly position: number;
  readonly count: number;
  readonly selected: boolean;
  readonly readOnly: boolean;
  readonly hintId: string;
  readonly onSelect: () => void;
  readonly onMove: (from: number, to: number) => void;
}): ReactNode {
  const { entry, position, count, selected, readOnly, onMove } = props;
  const { setNodeRef, transform, isDragging, drag } = useRoutingSortRow(
    entry.tier.key,
    readOnly,
  );
  return (
    <li
      ref={setNodeRef}
      style={{ transform }}
      className={cn(
        "flex min-w-0 flex-col transition-transform motion-reduce:transition-none",
        isDragging && "opacity-40",
      )}
    >
      <TooltipWrapper
        label={entry.models.join(" → ")}
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          className={cn(
            settingsRailRowClassName(selected),
            "min-w-0 flex-col items-start gap-0.5",
          )}
          {...drag}
          data-sort-focus={position}
          aria-current={selected ? "true" : undefined}
          aria-describedby={readOnly ? undefined : props.hintId}
          onClick={props.onSelect}
          onKeyDown={(event) => {
            if (!readOnly) reorderOnKey(event, position, count, onMove);
          }}
        >
          <span className="max-w-full truncate">
            {entry.tier.name === ""
              ? "New tier"
              : tierDisplayName(entry.tier.name)}
          </span>
          <span className="max-w-full truncate text-ui-xs text-muted-foreground">
            {entry.models.join(", ") || "No models yet"}
          </span>
        </button>
      </TooltipWrapper>
    </li>
  );
}

/** Every tier in the order they are matched, with search and "+ New tier". */
export function RoutingTierRail(props: {
  readonly tiers: readonly RoutingTier[];
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly selectedKey: string | null;
  readonly readOnly: boolean;
  readonly onSelect: (key: string) => void;
  readonly onMove: (from: number, to: number) => void;
  readonly onNewTier: () => void;
}): ReactNode {
  const { tiers, query, onQueryChange, selectedKey, readOnly, onMove } = props;
  const catalogs = useRoutingCatalogs();
  const searchBox = useRef<HTMLInputElement>(null);
  useEscapeClearsSearch({
    field: searchBox,
    filled: query !== "",
    onClear: () => onQueryChange(""),
  });
  const hintId = useId();
  const searchable = tiers.length > SEARCH_ABOVE;
  const needle = searchable ? query.trim().toLowerCase() : "";
  const entries = tiers
    .map((tier, index): RailEntry => ({
      tier,
      index,
      models: tier.candidates.map((candidate) =>
        rowLabel(candidate, modelsIn(catalogs, candidate.harnessId)),
      ),
    }))
    .filter(
      (entry) =>
        needle === "" ||
        // The tier being written stays listed until it has a name.
        (entry.tier.key === selectedKey && !entry.tier.saved) ||
        [tierDisplayName(entry.tier.name), ...entry.models]
          .join(" ")
          .toLowerCase()
          .includes(needle),
    );
  const move = (from: number, to: number): void =>
    onMove(entries[from].index, entries[to].index);
  const hasBlank = tiers.some(
    (tier) => tier.name === "" && tier.candidates.length === 0,
  );
  return (
    <>
      {searchable ? (
        <div className="flex shrink-0 px-2 pt-2 pb-1 max-md:px-0 max-md:pt-0">
          <InputGroup className="h-7 min-w-0 flex-1">
            <InputGroupAddon align="inline-start">
              <Search className="size-3.5" aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchBox}
              type="text"
              aria-label="Search tiers"
              placeholder="Search tiers"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
            />
            {query === "" ? null : (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  type="button"
                  size="icon-xs"
                  aria-label="Clear tier search"
                  onClick={() => {
                    onQueryChange("");
                    searchBox.current?.focus();
                  }}
                >
                  <X className="size-3.5" aria-hidden />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        </div>
      ) : null}
      {readOnly ? null : (
        <span id={hintId} className="sr-only">
          {REORDER_HINT}
        </span>
      )}
      <RoutingSortable
        ids={entries.map((entry) => entry.tier.key)}
        onMove={move}
      >
        <ul
          data-sort-list
          aria-label="Tiers"
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2 max-md:p-0"
        >
          {entries.map((entry, position) => (
            <RailRow
              key={entry.tier.key}
              entry={entry}
              position={position}
              count={entries.length}
              selected={entry.tier.key === selectedKey}
              readOnly={readOnly}
              hintId={hintId}
              onSelect={() => props.onSelect(entry.tier.key)}
              onMove={move}
            />
          ))}
          {entries.length === 0 && needle !== "" ? (
            <li>
              <NoMatchState
                things="tiers"
                query={query}
                note={null}
                onClear={() => onQueryChange("")}
                size="inline"
                testId={undefined}
              />
            </li>
          ) : null}
        </ul>
      </RoutingSortable>
      {readOnly ? null : (
        <div className="flex shrink-0 border-t border-border/60 p-2 max-md:mt-2 max-md:px-0 max-md:pb-0">
          <Button
            type="button"
            variant="muted"
            size="sm"
            className="w-full justify-start"
            data-new-tier
            disabled={hasBlank}
            onClick={props.onNewTier}
          >
            <Plus aria-hidden />
            New tier
          </Button>
        </div>
      )}
    </>
  );
}
