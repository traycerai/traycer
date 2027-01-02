import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { EnvironmentListRow } from "./environment-list-row";

interface DirectoryGroup {
  readonly ownerId: string;
  readonly createAction: ReactNode;
  readonly outside: ReactNode;
  readonly name: string;
  readonly personal: boolean;
  readonly rows: readonly {
    readonly id: string;
    readonly name: string;
    readonly isDefault: boolean;
    readonly description: string;
    readonly actions: ReactNode;
    readonly detail: ReactNode;
  }[];
}

export function EnvironmentDirectory(props: {
  readonly location: string | null;
  readonly computerRow: { id: string; content: ReactNode } | null;
  readonly groups: readonly DirectoryGroup[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <div className="min-w-0 divide-y divide-border/60">
      {props.location ? (
        <p className="px-2 py-1 text-ui-xs text-muted-foreground wrap-anywhere">
          {props.location}
        </p>
      ) : null}
      {props.groups.map((group) => (
        <div className="flex min-w-0 flex-col gap-1 py-2" key={group.ownerId}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1">
            <h3 className="min-w-0 text-ui-sm font-semibold wrap-anywhere">
              {group.name}
            </h3>
            {group.createAction}
          </div>
          {group.rows.map((row) => {
            const selected = row.id === props.selectedId;
            const defaultTitle = group.personal
              ? "Your default"
              : "Team default";
            return (
              <div role="group" aria-label={row.name} key={row.id}>
                <EnvironmentListRow
                  wrapText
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
                    <>
                      {row.actions}
                      <ChevronRight className="size-4 text-muted-foreground @max-[15rem]/env-row:hidden" />
                    </>
                  }
                />
                {row.detail}
                {row.id === props.computerRow?.id && props.computerRow.content}
              </div>
            );
          })}
          {group.outside}
        </div>
      ))}
    </div>
  );
}
