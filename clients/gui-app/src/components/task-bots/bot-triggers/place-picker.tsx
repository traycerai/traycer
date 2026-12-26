import { useEffect, useRef, useState } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  FailedLine,
  LoadingLine,
} from "@/components/task-bots/bot-triggers/read-lines";
import { useListCollisionPadding } from "@/components/task-bots/bot-triggers/use-list-collision-padding";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectTrigger } from "@/components/ui/select";
import {
  ALL_SCOPE,
  shownLabel,
  unnamedPlace,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { scopeLabels } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useNextPages,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import {
  useWeekCounts,
  type TriggerCountSource,
} from "@/hooks/bot-triggers/use-trigger-counts";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";

/** About a row: the next page is asked for before the list runs out. */
const NEXT_PAGE_MARGIN_PX = 36;

/** More rows than the open list ever shows at once. */
const ROWS_IN_VIEW = 10;

/** How long a scroll rests before the rows it stopped at ask for numbers. */
const SCROLL_REST_MS = 150;

type Place = { readonly key: string; readonly label: string };

/** Where a trigger listens: one of the service's places, or all of them. */
export function PlacePicker(props: {
  readonly provider: ConnectorProviderId;
  /** What the service calls a place, as its descriptor names the kind. */
  readonly kind: string;
  readonly scopeKey: string | null;
  /** The trigger is saved already, and keeps a place that is no longer listed. */
  readonly saved: boolean;
  /** An event is ticked and no place is chosen, which keeps Save off. */
  readonly missing: boolean;
  readonly scope: BotTriggerScopeOptions;
  readonly places: readonly BotTriggerScopeOption[];
  /** Null for a service that counts nothing. */
  readonly counts: TriggerCountSource | null;
  readonly disabled: boolean;
  readonly onScopeKey: (scopeKey: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const collisionPadding = useListCollisionPadding();
  const { provider, scope, scopeKey } = props;
  const labels = scopeLabels(props.kind);
  const listed = props.places.map(({ key, label }): Place => ({
    key,
    label: shownLabel(label, unnamedPlace(provider, key)),
  }));
  const { known, unlisted } = useStoredPlace(provider, scopeKey, scope, listed);
  if (
    scope.status === "ready" &&
    listed.length === 0 &&
    !scope.hasMore &&
    (scopeKey === null || scopeKey === ALL_SCOPE || !props.saved)
  )
    return <NoPlaces plural={labels.plural} />;
  const chosen = known ?? unlisted;
  const text =
    chosen?.label ??
    (scopeKey === null ? labels.prompt : `Loading ${labels.plural}`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SelectTrigger
        popup="dialog"
        size="sm"
        className="w-full pointer-coarse:min-h-11"
        disabled={props.disabled}
        aria-label={`${labels.name}: ${text}`}
        aria-invalid={props.missing}
        data-placeholder={chosen === null ? "" : undefined}
        data-testid={`bot-trigger-scope-${provider}`}
      >
        <span className="min-w-0 truncate">{text}</span>
      </SelectTrigger>
      <PopoverContent
        align="start"
        layout="bare"
        aria-label={labels.prompt}
        className="w-(--radix-popover-trigger-width)"
        collisionPadding={collisionPadding}
      >
        <PlaceList
          places={unlisted === null ? listed : [unlisted, ...listed]}
          chosen={chosen?.key ?? null}
          plural={labels.plural}
          scope={scope}
          counts={props.counts}
          onPick={(key) => {
            props.onScopeKey(key);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Said in place of the control when the service lists nothing. */
export function NoPlaces(props: { readonly plural: string }) {
  return (
    <p role="status" className="text-ui-xs text-muted-foreground">
      No {props.plural} available. Check your access.
    </p>
  );
}

/**
 * The place a trigger has: as the service lists it, or by its number where the
 * whole list was read without it. Neither while its name is still being read,
 * which can take later pages.
 */
function useStoredPlace(
  provider: ConnectorProviderId,
  scopeKey: string | null,
  scope: BotTriggerScopeOptions,
  listed: readonly Place[],
): { readonly known: Place | null; readonly unlisted: Place | null } {
  const known = listed.find(({ key }) => key === scopeKey) ?? null;
  const missing = scopeKey !== null && known === null;
  const seeking = missing && scope.hasMore && !scope.moreFailed;
  useNextPages(scope, seeking);
  const unlisted =
    missing && !seeking && scope.status !== "loading"
      ? { key: scopeKey, label: unnamedPlace(provider, scopeKey) }
      : null;
  return { known, unlisted };
}

function PlaceList(props: {
  readonly places: readonly Place[];
  readonly chosen: string | null;
  readonly plural: string;
  readonly scope: BotTriggerScopeOptions;
  readonly counts: TriggerCountSource | null;
  readonly onPick: (scopeKey: string) => void;
}) {
  const { chosen, plural, scope } = props;
  const [search, setSearch] = useState("");
  const [firstRow, setFirstRow] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const ready = scope.status === "ready";
  const wasReady = useRef(ready);
  // A field that is there at the opening is focused by the popover.
  useEffect(() => {
    if (ready && !wasReady.current) field.current?.focus();
    wasReady.current = ready;
  }, [ready]);
  const wanted = search.trim().toLowerCase();
  const rows = props.places.filter(({ label }) =>
    label.toLowerCase().includes(wanted),
  );
  const waiting = scope.hasMore && !scope.moreFailed;

  function loadNearEnd(): void {
    const pane = list.current;
    if (pane === null || !waiting || scope.loadingMore) return;
    const left = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
    if (left <= NEXT_PAGE_MARGIN_PX) void scope.loadMore();
  }
  // A search can leave too few rows to scroll, with matches on later pages.
  // After layout effects: the options' own drops any page asked for before it.
  useEffect(loadNearEnd);

  const rested = useDebouncedValue(firstRow, SCROLL_REST_MS);
  const weeks = useWeekCounts(
    props.counts,
    ready
      ? rows.slice(rested, rested + ROWS_IN_VIEW).map(({ key }) => key)
      : [],
  );
  return (
    <Command
      label={`Search ${plural}`}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      defaultValue={chosen ?? undefined}
    >
      {ready ? (
        <CommandInput
          ref={field}
          value={search}
          onValueChange={setSearch}
          placeholder={`Search ${plural}`}
        />
      ) : null}
      <CommandList
        ref={list}
        label={plural}
        onScroll={(event) => {
          const pane = event.currentTarget;
          setFirstRow(
            Math.floor((pane.scrollTop / pane.scrollHeight) * rows.length),
          );
          loadNearEnd();
        }}
      >
        {rows.length === 0 ? null : (
          <CommandGroup>
            {rows.map(({ key, label }) => {
              const week = weeks.get(key);
              return (
                <CommandItem
                  key={key}
                  value={key}
                  className="pointer-coarse:min-h-11"
                  data-checked={key === chosen}
                  aria-checked={key === chosen}
                  onSelect={() => props.onPick(key)}
                >
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {week === undefined ? null : (
                    // Named as the row's shortcut is, whose place it takes.
                    <span
                      data-slot="command-shortcut"
                      className="shrink-0 text-muted-foreground tabular-nums"
                    >
                      {week} last week
                    </span>
                  )}
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
        <PlacesRead
          plural={plural}
          scope={scope}
          waiting={waiting}
          empty={rows.length === 0}
          onRetry={() => list.current?.focus()}
        />
      </CommandList>
    </Command>
  );
}

/** What the list of places waits for: its read, a retry or its next page. */
export function PlacesRead(props: {
  readonly plural: string;
  readonly scope: BotTriggerScopeOptions;
  readonly waiting: boolean;
  readonly empty: boolean;
  /** Before a retry, which takes its button and so the focus away. */
  readonly onRetry: () => void;
}) {
  const { plural, scope } = props;
  const again = scope.status === "unavailable" && scope.refreshing;
  if (scope.status === "loading" || again || props.waiting)
    return <LoadingLine text={`Loading ${plural}`} className="px-3 py-2" />;
  if (scope.status === "unavailable" || scope.moreFailed) {
    const retry = scope.moreFailed ? () => void scope.loadMore() : scope.retry;
    return (
      <div className="flex flex-col items-start gap-1 px-3 py-2">
        <FailedLine text={`Couldn't load ${plural}`} className={undefined} />
        {retry === null ? null : (
          <Button
            type="button"
            variant="link"
            size="inline"
            className="pointer-coarse:min-h-11"
            onClick={() => {
              props.onRetry();
              retry();
            }}
            onKeyDown={(event) => {
              // The list takes Enter for the place its cursor is on.
              if (event.key === "Enter") event.stopPropagation();
            }}
          >
            Try again
          </Button>
        )}
      </div>
    );
  }
  if (!props.empty) return null;
  return (
    <p role="status" className="px-3 py-2 text-ui-sm text-muted-foreground">
      No matches
    </p>
  );
}
