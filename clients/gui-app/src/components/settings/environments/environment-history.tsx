import { useState } from "react";
import { z } from "zod";
import { Check, ChevronDown } from "lucide-react";
import { historyEntrySchema } from "@traycer/protocol/environment/operation-codecs";
import {
  environmentPath,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandItem,
  CommandGroup,
  CommandInput,
  CommandList,
} from "@/components/ui/command";
import type { DirectoryIdentity } from "@/hooks/environment/scoped-authn";
import { SettingsPanelShell } from "../settings-panel-shell";
import { DirectoryFailure } from "./directory-failure";
import { SettingsPageLoading } from "../settings-page-loading";
import { usePeopleRead } from "../members/people-service";
import type { SettingsDirectory } from "./settings-picker-context";

const events = z.array(historyEntrySchema);
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const time = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const actionLabels = new Map([
  ["environment.rename", "Environment renamed"],
  ["environment.create", "Environment created"],
  ["environment.audience", "Access changed"],
  ["environment.accept", "Invitation accepted"],
  ["environment.invite", "Invitation sent"],
  ["environment.request.answer", "Request answered"],
  ...[
    "member.joined",
    "environment.members",
    "environment.add",
    "environment.leave",
    "environment.remove",
    "environment.role",
  ].map((action): [string, string] => [action, "Members changed"]),
]);

function Changes({
  identity,
  id,
}: {
  identity: DirectoryIdentity;
  id: string;
}) {
  const history = usePeopleRead(
    identity,
    "scoped.directory.history",
    environmentPath(id) + "/activity",
    events,
  );
  if (
    history.isError ||
    history.data?.some(
      (event) =>
        !event.visibleChanges.some((change) => change.environmentId === id),
    )
  )
    return (
      <DirectoryFailure
        retry={history.isFetching ? null : () => void history.refetch()}
      />
    );
  if (!history.data) return <SettingsPageLoading />;
  return (
    <ol className="divide-y divide-border/40">
      {history.data.map((event) => {
        const { eventId, atMs, action } = event;
        const label =
          event.title ?? actionLabels.get(action) ?? "Environment changed";
        const detail = event.detail ? " · " + event.detail : "";
        const description =
          day.format(atMs) + " · " + time.format(atMs) + " UTC" + detail;
        return (
          <li key={eventId} className="space-y-1 px-4 py-3 wrap-anywhere">
            <p className="text-ui-sm font-medium">{label}</p>
            <p className="text-ui-sm text-muted-foreground">{description}</p>
          </li>
        );
      })}
    </ol>
  );
}

export function EnvironmentHistory({
  identity,
  picker,
  initial,
}: {
  identity: DirectoryIdentity;
  picker: SettingsDirectory;
  initial: string;
}) {
  const [selected, setSelected] = useState(initial);
  const [choosing, setChoosing] = useState(false);
  const groups = picker.groups
    .map((group) => ({
      ...group,
      choices: group.choices.filter((home) =>
        home.capabilities.includes("readHistory"),
      ),
    }))
    .filter((group) => group.choices.length > 0);
  const current = groups
    .flatMap((group) => group.choices)
    .find((item) => item.id === selected);
  if (!current) return <p role="alert">{SETTINGS_REFUSED_MESSAGE}</p>;
  if (choosing)
    return (
      <SettingsPanelShell
        title="History"
        descriptionIncludesScope
        description="Filter changes by environment."
      >
        <Command
          selection="flat"
          variant="embedded"
          onKeyDown={(event) => {
            if (event.key === "Escape") setChoosing(false);
          }}
        >
          <CommandInput placeholder="Find an environment" />
          <CommandList>
            {groups.map((group) => (
              <CommandGroup key={group.id} heading={group.name}>
                {group.choices.map((home) => (
                  <CommandItem
                    key={home.id}
                    value={home.id}
                    keywords={[group.name, home.name]}
                    onSelect={() => {
                      setSelected(home.id);
                      setChoosing(false);
                    }}
                  >
                    <span>{home.name}</span>
                    {home.id === selected ? (
                      <Check className="ml-auto" />
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </SettingsPanelShell>
    );
  return (
    <SettingsPanelShell
      title="History"
      descriptionIncludesScope
      description="Changes to people, settings, spending and tasks."
      scopeControl={
        <Button
          size="sm"
          variant="outline"
          className="max-w-full"
          aria-label="Environment"
          onClick={() => setChoosing(true)}
        >
          <span className="min-w-0 truncate">
            {current.owner} / {current.name}
          </span>
          <ChevronDown />
        </Button>
      }
    >
      <Changes key={current.id} id={current.id} identity={identity} />
    </SettingsPanelShell>
  );
}
