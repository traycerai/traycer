import { useId, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
        <Button
          type="button"
          variant="pane-row"
          size="card-row"
          {...drag}
          data-sort-focus={position}
          aria-current={selected ? "true" : undefined}
          aria-describedby={readOnly ? undefined : props.hintId}
          onClick={props.onSelect}
          onKeyDown={(event) => {
            if (!readOnly) reorderOnKey(event, position, count, onMove);
          }}
        >
          <span className="flex min-w-0 flex-col items-start">
            <span className="max-w-full truncate font-semibold">
              {entry.tier.name === ""
                ? "New tier"
                : tierDisplayName(entry.tier.name)}
            </span>
            <span className="max-w-full truncate text-ui-xs text-muted-foreground">
              {entry.models.join(", ") || "No models yet"}
            </span>
          </span>
        </Button>
      </TooltipWrapper>
    </li>
  );
}

/** Every tier in the order they are matched, with search and "+ New tier". */
export function RoutingTierRail(props: {
  readonly tiers: readonly RoutingTier[];
  readonly selectedKey: string | null;
  readonly readOnly: boolean;
  readonly className: string;
  readonly onSelect: (key: string) => void;
  readonly onMove: (from: number, to: number) => void;
  readonly onNewTier: () => void;
}): ReactNode {
  const { tiers, selectedKey, readOnly, onMove } = props;
  const catalogs = useRoutingCatalogs();
  const [query, setQuery] = useState("");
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
    <div className={cn("flex min-h-0 flex-col", props.className)}>
      {searchable ? (
        <div className="px-2.5 pt-2.5">
          <Input
            type="search"
            aria-label="Search tiers"
            placeholder="Search tiers"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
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
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2"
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
            <li className="px-2 py-1 text-ui-sm text-muted-foreground">
              No tier matches
            </li>
          ) : null}
        </ul>
      </RoutingSortable>
      {readOnly ? null : (
        <div className="flex border-t border-border px-2 py-2">
          <Button
            type="button"
            variant="muted"
            size="sm"
            data-new-tier
            disabled={hasBlank}
            onClick={() => {
              setQuery("");
              props.onNewTier();
            }}
          >
            <Plus aria-hidden />
            New tier
          </Button>
        </div>
      )}
    </div>
  );
}
