import { CheckIcon } from "lucide-react";
import { useRef, useState } from "react";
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
import { shownLabel } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  mostText,
  placeId,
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
        <TickList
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

function TickList(props: {
  readonly kind: string;
  readonly most: number;
  readonly places: readonly string[] | null;
  /** Chosen places the service no longer lists, so that they can be unticked. */
  readonly gone: readonly NamedPlace[];
  readonly scope: BotTriggerScopeOptions;
  readonly onPlaces: (places: readonly string[] | null) => void;
}) {
  const { kind, scope } = props;
  const { plural, name } = scopeLabels(kind);
  const [search, setSearch] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const typed = search.trim();
  const matches = (label: string): boolean =>
    label.toLowerCase().includes(typed.toLowerCase());
  const chosen = props.places ?? [];
  const full = chosen.length >= props.most;
  const rows = [
    ...props.gone,
    ...scope.options.flatMap(({ key, label }) => {
      const id = placeId(key);
      return id === null
        ? []
        : [{ id, label: shownLabel(label, `${name} ${id}`) }];
    }),
  ].filter(({ label }) => matches(label));
  const all = `All ${plural}`;
  const waiting = scope.hasMore && !scope.moreFailed;
  // Only the row for all places opens the trigger up to all of them.
  const toggle = (id: string): void =>
    props.onPlaces(
      chosen.includes(id)
        ? chosen.filter((item) => item !== id)
        : [...chosen, id],
    );
  return (
    <Command
      label={`Search ${plural}`}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={
          scope.whole === null
            ? `Search ${plural}`
            : `Search ${placesIn(scope.whole).length.toLocaleString()} ${plural}`
        }
      />
      <CommandList ref={list} label={plural} aria-multiselectable>
        <CommandGroup>
          {matches(all) ? (
            <TickRow
              value="all"
              label={all}
              ticked={props.places === null}
              disabled={false}
              onTick={() => props.onPlaces(null)}
            />
          ) : null}
          {rows.map(({ id, label }) => {
            const ticked = chosen.includes(id);
            const barred = full && !ticked;
            return (
              <TickRow
                key={id}
                value={`place:${id}`}
                label={label}
                ticked={ticked}
                disabled={barred}
                onTick={() => toggle(id)}
              />
            );
          })}
        </CommandGroup>
        {rows.length === 0 && !matches(all) && !waiting ? (
          <p
            role="status"
            className="px-3 py-2 text-ui-sm wrap-anywhere text-muted-foreground"
          >
            No {plural} match “{typed}”
          </p>
        ) : null}
        <PlacesRead
          plural={plural}
          scope={scope}
          waiting={waiting}
          empty={false}
          onRetry={() => list.current?.focus()}
        />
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

function TickRow(props: {
  readonly value: string;
  readonly label: string;
  readonly ticked: boolean;
  readonly disabled: boolean;
  readonly onTick: () => void;
}) {
  return (
    <CommandItem
      value={props.value}
      className="pointer-coarse:min-h-11"
      aria-checked={props.ticked}
      disabled={props.disabled}
      onSelect={props.onTick}
    >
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
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
    </CommandItem>
  );
}
