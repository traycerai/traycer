import { useMemo, type ReactNode } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { cn } from "@/lib/utils";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  environmentSwitchLabel,
  taskListEnvironments,
  tickedEnvironmentIds,
} from "./task-list-grouping";

/** Stable while the directory has not answered, so the memo below holds. */
const EMPTY_DIRECTORY: readonly EnvironmentDescriptorV11[] = [];

/**
 * The environments whose tasks the list shows. Any number can be ticked, but
 * at least one stays: the last one ticked ignores its click. The menu stays
 * open across ticks: each one is a filter, not a destination.
 */
export function TaskListEnvironmentSwitcher(): ReactNode {
  const query = useEnvironmentListQuery(true);
  useRereadEnvironmentListOnFocus(true);
  const excluded = useSideTabStripStore(
    (state) => state.excludedEnvironmentIds,
  );
  const directory = query.data?.environments ?? EMPTY_DIRECTORY;
  const environments = useMemo(
    () => taskListEnvironments(directory),
    [directory],
  );
  const ticked = useMemo(
    () => tickedEnvironmentIds(environments, excluded),
    [environments, excluded],
  );
  const label = environmentSwitchLabel(environments, ticked);
  const dots = environments.filter((environment) => ticked.has(environment.id));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Environments"
          data-testid="task-list-environment-switcher"
          className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-ui-xs outline-none hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 [-webkit-app-region:no-drag]"
        >
          {dots.length === 0 ? null : (
            <span className="flex shrink-0 items-center gap-0.5">
              {dots.map((environment) => (
                <span
                  key={environment.id}
                  className={cn("size-1.5 rounded-full", environment.dotClass)}
                />
              ))}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>Environments</DropdownMenuLabel>
        {environments.map((environment) => (
          <DropdownMenuCheckboxItem
            key={environment.id}
            checked={ticked.has(environment.id)}
            onCheckedChange={(checked) => {
              if (!checked && ticked.size === 1) return;
              const store = useSideTabStripStore.getState();
              // With every shown one unticked in storage, all show ticked:
              // storage takes what is shown first, so the click changes it.
              for (const option of environments) {
                if (ticked.has(option.id) && excluded.includes(option.id)) {
                  store.setEnvironmentTicked(option.id, true);
                }
              }
              store.setEnvironmentTicked(environment.id, checked);
            }}
            onSelect={(event) => {
              event.preventDefault();
            }}
          >
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                environment.dotClass,
              )}
            />
            {environment.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
