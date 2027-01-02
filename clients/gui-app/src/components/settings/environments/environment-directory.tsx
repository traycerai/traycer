import { ChevronRight } from "lucide-react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { EnvironmentListRow } from "./environment-list-row";

interface DirectoryGroup {
  readonly ownerId: string;
  readonly name: string;
  readonly personal: boolean;
  readonly rows: readonly {
    readonly id: string;
    readonly name: string;
    readonly isDefault: boolean;
    readonly description: string;
  }[];
}

export function EnvironmentDirectory(props: {
  readonly location: string | null;
  readonly groups: readonly DirectoryGroup[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <SettingsPanelShell
      title="Environments"
      description={props.location}
      descriptionIncludesScope
    >
      <div className="divide-y divide-border/60">
        {props.groups.map((group) => (
          <div className="flex flex-col gap-1 p-3" key={group.ownerId}>
            <h3 className="px-2 pb-1 text-ui-sm font-semibold">{group.name}</h3>
            {group.rows.map((row) => {
              const selected = row.id === props.selectedId;
              const defaultTitle = group.personal
                ? "Your default"
                : "Team default";
              return (
                <div role="group" aria-label={row.name} key={row.id}>
                  <EnvironmentListRow
                    testId={row.id}
                    title={row.name}
                    subtitle={row.description}
                    defaultBadge={row.isDefault ? defaultTitle : undefined}
                    tileKind={group.personal ? "personal" : "team"}
                    hostIcon={null}
                    shortId={null}
                    selected={selected}
                    isActiveEnv={selected}
                    localLabel={null}
                    onSelect={() => props.onSelect(row.id)}
                    trailingAction={
                      <ChevronRight className="size-4 text-muted-foreground" />
                    }
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </SettingsPanelShell>
  );
}
