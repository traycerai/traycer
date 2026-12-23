import { useState, type ReactNode } from "react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandNoMatch,
} from "@/components/ui/command";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectTrigger } from "@/components/ui/select";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import {
  DEFAULT_PROVIDER_RAIL_VIEW,
  filterProviderRail,
  isProviderRailViewActive,
  PROVIDER_RAIL_STATUS,
  PROVIDER_RAIL_STATUS_OPTIONS,
  type ProviderRailStatus,
  type ProviderRailView,
} from "./provider-rail-filter";

export interface ProviderSwitcherRow {
  readonly providerId: ProviderId;
  readonly enabled: boolean | undefined;
  readonly subtitle: string | null;
}

/** What the list says when the status filter, not a search, hid every row. */
const NONE_WITH_STATUS: Record<ProviderRailStatus, string | null> = {
  [PROVIDER_RAIL_STATUS.All]: null,
  [PROVIDER_RAIL_STATUS.Enabled]: "No enabled providers",
  [PROVIDER_RAIL_STATUS.Disabled]: "No disabled providers",
};

/**
 * The open provider's name and state, and the way to another: a searchable list
 * of every provider the page has. It heads the provider's own settings, so the
 * page needs neither a second list beside the Settings sidebar nor a title
 * under this one.
 *
 * Searching or filtering changes the list alone: the open provider, its tab and
 * its unsaved edits stay until another is picked.
 */
export function ProviderSwitcher(props: {
  readonly rows: readonly ProviderSwitcherRow[];
  readonly providerId: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
  /** Off where every row is enabled by construction (a host's own view). */
  readonly statusFilter: boolean;
}): ReactNode {
  const { rows, providerId } = props;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<ProviderRailView>(
    DEFAULT_PROVIDER_RAIL_VIEW,
  );
  const listed = filterProviderRail(rows, view);
  const name = PROVIDER_DISPLAY_NAMES[providerId];
  const state =
    rows.find((row) => row.providerId === providerId)?.subtitle ?? null;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setView(DEFAULT_PROVIDER_RAIL_VIEW);
      }}
    >
      <SelectTrigger
        popup="dialog"
        aria-label={
          state === null ? `Provider: ${name}` : `Provider: ${name}, ${state}`
        }
        className="max-w-full min-w-56"
        data-testid="provider-switcher"
      >
        <span className="flex min-w-0 items-center gap-2">
          <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />
          <span className="min-w-0 truncate font-medium">{name}</span>
          {state === null ? null : (
            <span className="shrink-0 text-ui-xs text-muted-foreground">
              {state}
            </span>
          )}
        </span>
      </SelectTrigger>
      <PopoverContent align="start" layout="bare" className="w-80">
        <Command
          label="Search providers"
          variant="embedded"
          selection="flat"
          shouldFilter={false}
          defaultValue={providerId}
        >
          <CommandInput
            value={view.query}
            onValueChange={(query) =>
              setView((current) => ({ ...current, query }))
            }
            placeholder="Search providers…"
            aria-label="Search providers"
            data-testid="provider-rail-search-input"
          />
          {props.statusFilter ? (
            <div
              role="presentation"
              className="shrink-0 px-1 pt-1"
              // The list would take the Enter for its highlighted provider.
              onKeyDown={(event) => event.stopPropagation()}
            >
              <SettingsSegmentedControl
                value={view.status}
                options={PROVIDER_RAIL_STATUS_OPTIONS}
                onChange={(status) =>
                  setView((current) => ({ ...current, status }))
                }
                ariaLabel="Show providers"
                disabled={false}
                fill
              />
            </div>
          ) : null}
          {/* A typed search that finds nothing says so itself, below. */}
          <p role="status" className="sr-only">
            {isProviderRailViewActive(view) &&
            (listed.length > 0 || view.query.trim() === "")
              ? `${String(listed.length)} ${listed.length === 1 ? "provider" : "providers"}`
              : null}
          </p>
          <CommandList label="Providers">
            <CommandNoMatch
              things="providers"
              empty={NONE_WITH_STATUS[view.status]}
            />
            <CommandGroup>
              {listed.map((row) => (
                <CommandItem
                  key={row.providerId}
                  value={row.providerId}
                  data-checked={row.providerId === providerId}
                  data-settings-provider-id={row.providerId}
                  data-settings-provider-enabled={row.enabled}
                  onSelect={() => {
                    setOpen(false);
                    props.onSelect(row.providerId);
                  }}
                >
                  <HarnessIcon
                    harnessId={providerIdToGuiHarnessId(row.providerId)}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {PROVIDER_DISPLAY_NAMES[row.providerId]}
                  </span>
                  {/* Under Disabled, each of them would say "off". */}
                  {row.subtitle === null ||
                  view.status === PROVIDER_RAIL_STATUS.Disabled ? null : (
                    <span className="shrink-0 text-ui-xs text-muted-foreground">
                      {row.subtitle}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
