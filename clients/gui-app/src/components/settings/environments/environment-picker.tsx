import type { Discovery } from "@traycer/protocol/environment/environment-operations";
import { SettingsDirectoryRefresh } from "./settings-directory-refresh";
import { useState } from "react";
import { ChevronDown, ChevronsUpDown, Cloud, Users } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetTrigger,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Command,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandItem,
  CommandEmpty,
} from "@/components/ui/command";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import {
  environmentLabel,
  type JoinedEnvironment,
} from "@/components/environments/environment-view";
import { EnvironmentListRow } from "./environment-list-row";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";

export interface SettingsPickerProps {
  readonly selected: Omit<JoinedEnvironment, "role"> & {
    readonly role: JoinedEnvironment["role"] | null;
  };
  readonly computer: string | null;
  readonly groups: readonly {
    readonly id: string;
    readonly personal: boolean;
    readonly name: string;
    readonly directoryRevision: string;
    readonly choices: readonly JoinedEnvironment[];
    readonly outside?: readonly Discovery[];
  }[];
  readonly onSelect: (id: string) => ConfigurationPick | null;
}

function PhoneEnvironmentLabel({
  home,
  computer,
}: {
  home: SettingsPickerProps["selected"];
  computer: string | null;
}) {
  const label = environmentLabel(home);
  return (
    <span className="flex min-w-0 items-baseline text-left">
      <span className="min-w-0 truncate">{home.owner}</span>
      {label !== home.owner && (
        <span className="max-w-full shrink-0 wrap-anywhere whitespace-pre-wrap">{` / ${home.name}`}</span>
      )}
      {computer ? (
        <span className="max-w-1/3 min-w-0 truncate whitespace-pre">{` · ${computer}`}</span>
      ) : null}
    </span>
  );
}

export function PhoneEnvironmentPicker(props: SettingsPickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          data-testid="settings-phone-scope-line"
          variant="muted"
          size="sm"
          className="-ml-2 h-auto min-h-7 min-w-0 max-w-full"
        >
          <PhoneEnvironmentLabel
            home={props.selected}
            computer={props.computer}
          />
          <ChevronDown />
        </Button>
      </SheetTrigger>
      <SheetContent side="bottom">
        <SettingsDirectoryRefresh />
        <div className="flex max-h-[85dvh] flex-col gap-2 overflow-auto px-3 pb-6">
          <SheetHeader>
            <SheetTitle>Environments</SheetTitle>
          </SheetHeader>
          {props.groups.flatMap((group) =>
            group.choices.map((home) => (
              <EnvironmentListRow
                key={home.id}
                testId={home.id}
                selected={home.id === props.selected.id}
                isActiveEnv={home.id === props.selected.id}
                localLabel={null}
                tileKind={group.personal ? "personal" : "team"}
                hostIcon={null}
                title={<PhoneEnvironmentLabel home={home} computer={null} />}
                shortId={null}
                subtitle=""
                trailingAction={null}
                onSelect={() => {
                  props.onSelect(home.id);
                  setOpen(false);
                }}
              />
            )),
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function SettingsEnvironmentPicker(props: SettingsPickerProps) {
  const [open, setOpen] = useState(false);
  const Icon = props.selected.personal ? Cloud : Users;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Switch environment"
          data-testid="environment-picker-trigger"
          className="flex w-full items-center gap-2 rounded-md border p-2 text-left"
        >
          <Icon className="size-4" />
          <span className="grid min-w-0 flex-1">
            <span className="truncate text-ui-sm font-medium">
              {environmentLabel(props.selected)}
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {props.selected.role}
            </span>
          </span>
          <ChevronsUpDown className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="panel"
        align="start"
        className="w-[min(92vw,20rem)]"
        aria-label="Switch environment"
      >
        <SettingsDirectoryRefresh />
        <Command variant="embedded" selection="flat" label="Switch environment">
          <CommandInput placeholder="Find an environment" />
          <CommandList className="max-h-[60vh]">
            <CommandEmpty>No matching environments</CommandEmpty>
            {props.groups.map((group) => {
              const Tile = group.personal ? Cloud : Users;
              return (
                <CommandGroup heading={group.name} key={group.id}>
                  {group.choices.map((home) => (
                    <CommandItem
                      key={home.id}
                      value={home.id}
                      keywords={[home.owner, home.name]}
                      data-checked={props.selected.id === home.id}
                      onSelect={() => {
                        props.onSelect(home.id);
                        setOpen(false);
                      }}
                    >
                      <Tile />
                      <span className="flex flex-1 items-center gap-2">
                        <span className="truncate">{home.name}</span>
                        {home.isDefault ? (
                          <Badge variant="muted" size="xs">
                            {group.personal ? "Your default" : "Team default"}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="text-ui-xs text-muted-foreground">
                        {home.role}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
