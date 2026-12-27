import { CheckIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  NoPlaces,
  PlacesRead,
} from "@/components/task-bots/bot-triggers/place-picker";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import {
  mostText,
  placeId,
  placeLabel,
  placesIn,
  placesText,
  type NamedPlace,
} from "@/hooks/bot-triggers/shared-trigger-places";
import { scopeLabels } from "@/hooks/bot-triggers/trigger-form-services";
import {
  useNextPages,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { cn } from "@/lib/utils";

/** Where a trigger listens: all of the service's places, or any it has ticked. */
export function PlacesPicker(props: {
  readonly provider: ConnectorProviderId;
  readonly kind: string;
  /** How many a trigger can hold. */
  readonly most: number;
  /** The IDs of the chosen places, none once all are unticked; null for all. */
  readonly places: readonly string[] | null;
  /** The same by name; null while a name isn't known. */
  readonly named: readonly NamedPlace[] | null;
  readonly scope: BotTriggerScopeOptions;
  readonly disabled: boolean;
  readonly onPlaces: (places: readonly string[] | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const { kind, named, places, provider, scope } = props;
  const labels = scopeLabels(kind);
  const unnamed = places !== null && named === null;
  // The list says how many places there are, and a chosen one may be on any page.
  useNextPages(scope, open || unnamed);
  if (scope.status === "unavailable" && !scope.refreshing)
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FailedLine
          text={`Couldn't load ${labels.plural} from ${connectorProviderLabel(provider)}`}
          className={undefined}
        />
        {scope.retry === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:min-h-11"
            disabled={props.disabled}
            onClick={scope.retry}
          >
            Try again
          </Button>
        )}
      </div>
    );
  if (
    scope.status === "ready" &&
    placesIn(scope.options).length === 0 &&
    !scope.hasMore &&
    places === null
  )
    return <NoPlaces plural={labels.plural} />;
  const loading = placesLoading(scope, unnamed);
  const text = loading
    ? `Loading ${labels.plural}`
    : placesText(kind, places, named);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SelectTrigger
        popup="dialog"
        size="sm"
        className={cn(
          "w-full pointer-coarse:min-h-11",
          loading && "[&>svg]:hidden",
        )}
        disabled={props.disabled || scope.status !== "ready"}
        aria-label={`${labels.name}: ${text}`}
        data-placeholder={isPlaceholder(loading, places) ? "" : undefined}
        data-testid={`bot-trigger-scope-${provider}`}
      >
        <PlacesText text={text} loading={loading} />
      </SelectTrigger>
      <PopoverContent
        align="start"
        layout="bare"
        aria-label={labels.prompt}
        className="w-(--radix-popover-trigger-width)"
      >
        <PlacesList
          kind={kind}
          most={props.most}
          places={places}
          gone={(named ?? []).filter((place) => place.gone)}
          scope={scope}
          onPlaces={props.onPlaces}
        />
      </PopoverContent>
    </Popover>
  );
}

function PlacesText(props: {
  readonly text: string;
  readonly loading: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {props.loading ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
      <span className="min-w-0 truncate">{props.text}</span>
    </span>
  );
}

/** Whether the control says something else than where the trigger listens. */
function isPlaceholder(
  loading: boolean,
  places: readonly string[] | null,
): boolean {
  return loading || places?.length === 0;
}

/** Whether the list, or the name of a chosen place in it, is still being read. */
function placesLoading(
  { status, hasMore, moreFailed }: BotTriggerScopeOptions,
  unnamed: boolean,
): boolean {
  return status !== "ready" || (unnamed && hasMore && !moreFailed);
}

type Ticks = {
  readonly kind: string;
  readonly most: number;
  readonly places: readonly string[] | null;
  /** Chosen places the service no longer lists, so that they can be unticked. */
  readonly gone: readonly NamedPlace[];
  readonly onPlaces: (places: readonly string[] | null) => void;
};

/** The form ticks several places. A direct add acts on a single press. */
export function PlacesList(
  props: { readonly scope: BotTriggerScopeOptions } & (
    | Ticks
    | {
        readonly kind: string;
        readonly disabled: boolean;
        readonly onPick: (id: string | null) => void;
      }
  ),
) {
  const { kind, scope } = props;
  const { plural } = scopeLabels(kind);
  const single = "onPick" in props;
  const places = placesIn(scope.options);
  const searchable = !single || places.length >= 10;
  const [search, setSearch] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const navigated = useRef(false);
  const typed = search.trim();
  const matches = (label: string): boolean =>
    label.toLowerCase().includes(typed.toLowerCase());
  const chosen = "places" in props && props.places !== null ? props.places : [];
  const full = !single && chosen.length >= props.most;
  const rows = [
    ...(single ? [] : props.gone),
    ...places.flatMap(({ key, label }) => {
      const id = placeId(key);
      return id === null ? [] : [{ id, label: placeLabel(kind, id, label) }];
    }),
  ].filter(({ label }) => matches(label));
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!single || isCoarsePointer()) return;
    (input.current ?? list.current)?.focus();
  }, [single, searchable]);
  const all = `All ${plural}`;
  const waiting = scope.hasMore && !scope.moreFailed;
  const row = (id: string | null, label: string) => {
    const value = id === null ? "all" : `place:${id}`;
    let ticked: boolean | undefined;
    if (!single)
      ticked = id === null ? props.places === null : chosen.includes(id);
    const pick = (): void => {
      if (single) props.onPick(id);
      else if (id === null) props.onPlaces(null);
      else
        props.onPlaces(
          ticked ? chosen.filter((item) => item !== id) : [...chosen, id],
        );
    };
    return (
      <PlaceRow
        key={value}
        value={value}
        label={label}
        ticked={ticked}
        disabled={single ? props.disabled : id !== null && full && !ticked}
        onPick={pick}
      />
    );
  };
  const searchBox = () => {
    if (!searchable) return null;
    const placeholder =
      scope.whole === null
        ? `Search ${plural}`
        : `Search ${placesIn(scope.whole).length.toLocaleString()} ${plural}`;
    return (
      <CommandInput
        ref={input}
        value={search}
        onValueChange={(next) => {
          navigated.current = false;
          setSearch(next);
        }}
        placeholder={placeholder}
      />
    );
  };
  const status = () => {
    if (
      single &&
      places.length === 0 &&
      scope.status === "ready" &&
      !scope.hasMore
    )
      return (
        <div className="px-3 py-2">
          <NoPlaces plural={plural} />
        </div>
      );
    if (rows.length > 0 || !typed || (!single && matches(all)) || waiting)
      return null;
    return (
      <p
        role="status"
        className="px-3 py-2 text-ui-sm wrap-anywhere text-muted-foreground"
      >
        No {plural} match “{typed}”
      </p>
    );
  };
  const listProps = single
    ? {
        tabIndex: searchable ? -1 : 0,
        className: "scroll-pb-12",
      }
    : { "aria-multiselectable": true };
  return (
    <Command
      label={`Search ${plural}`}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      defaultValue={single ? "none" : undefined}
      onKeyDown={(event) => {
        if (!single) return;
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          navigated.current = true;
        // cmdk can move to All when a search has no matches and leave it
        // there even after a later page arrives. Only explicit navigation
        // may make Enter choose it.
        if (
          event.key === "Enter" &&
          !navigated.current &&
          list.current?.querySelector(
            '[aria-selected="true"][data-value="all"]',
          )
        )
          event.preventDefault();
      }}
    >
      {searchBox()}
      <CommandList ref={list} label={plural} {...listProps}>
        <CommandGroup>
          {!single && matches(all) ? row(null, all) : null}
          {rows.map(({ id, label }) => row(id, label))}
        </CommandGroup>
        {status()}
        <PlacesRead
          plural={plural}
          scope={scope}
          waiting={waiting}
          empty={false}
          onRetry={() => list.current?.focus()}
        />
        {single ? (
          <div className="sticky bottom-0 border-t border-border/60 bg-popover">
            <CommandGroup>{row(null, all)}</CommandGroup>
          </div>
        ) : null}
      </CommandList>
      {full ? (
        <p
          role="status"
          className="border-t border-border/60 px-3 py-2 text-ui-sm text-muted-foreground"
        >
          {mostText(kind, props.most)}
        </p>
      ) : null}
    </Command>
  );
}

function PlaceRow(props: {
  readonly value: string;
  readonly label: string;
  readonly ticked: boolean | undefined;
  readonly disabled: boolean;
  readonly onPick: () => void;
}) {
  return (
    <CommandItem
      value={props.value}
      className="pointer-coarse:min-h-11"
      aria-checked={props.ticked}
      disabled={props.disabled}
      onSelect={props.onPick}
    >
      {props.ticked === undefined ? null : (
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground",
            props.ticked && "border-primary bg-primary",
          )}
        >
          {props.ticked ? (
            <CheckIcon className="size-3.5 text-primary-foreground!" />
          ) : null}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
    </CommandItem>
  );
}
