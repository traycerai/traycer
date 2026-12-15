import { useEffect, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Lock } from "lucide-react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamContentNeedsHost } from "@/components/settings/environment/team-content-needs-host";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  TeamViewingHostPicker,
  TeamViewingHostSwitch,
} from "@/components/settings/environment/team-viewing-host-picker";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  DeletedSkill,
  ListedSkill,
  SkillList,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { FROZEN_LOCK_TOOLTIP } from "@/lib/skill-store/skill-store-words";
import { NeedsApproval, SkillSearch } from "./skill-list-tab";
import type { OpenOverList } from "./skill-open-selection";
import { SkillDialog } from "./skill-dialog";
import { BuiltInFollowingDialog } from "./built-in-following-dialog";

type BuiltInTabProps = {
  readonly environmentId: string;
  readonly list: UseQueryResult<SkillList | null>;
  readonly deleted: UseQueryResult<readonly DeletedSkill[]>;
  readonly open: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList | null) => void;
  readonly onOpenSkill: (skill: ListedSkill) => void;
  readonly onRemoved: () => void;
};

type BuiltInRow = {
  readonly name: string;
  readonly description: string;
  readonly skill: ListedSkill | null;
};

function builtInRows(
  shipped: readonly { readonly name: string; readonly description: string }[],
  skills: readonly ListedSkill[],
  deleted: readonly DeletedSkill[],
): BuiltInRow[] {
  const removed = new Set(
    deleted.filter((skill) => skill.builtIn).map((skill) => skill.name),
  );
  const rows = new Map<string, BuiltInRow>();
  for (const skill of shipped)
    if (!removed.has(skill.name))
      rows.set(skill.name, { ...skill, skill: null });
  for (const skill of skills) {
    if (skill.builtIn === null || removed.has(skill.builtIn.name)) continue;
    const name = skill.builtIn.name;
    const existing = rows.get(name);
    if (
      existing === undefined &&
      skill.inUse === null &&
      skill.waiting.length === 0
    )
      continue;
    rows.set(name, {
      name,
      description:
        skill.inUse !== null
          ? (skill.inUse.description ?? "")
          : (existing?.description ?? ""),
      skill,
    });
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function BuiltInSkillsTab(props: BuiltInTabProps): ReactNode {
  const scope = useTeamViewingHost();
  const configuration = useConfigurationName();
  const [picking, setPicking] = useState(false);
  const shipped = useHostQuery({
    client: scope.client,
    method: "environment.builtInSkills.list",
    params: { environmentId: props.environmentId },
    cacheKeyIdentity: undefined,
    options: { enabled: scope.client !== null },
  });
  if (
    (scope.viewingHost !== null &&
      shipped.isError &&
      shipped.data === undefined) ||
    props.list.data === null ||
    (props.list.isError && props.list.data === undefined) ||
    (props.deleted.isError && props.deleted.data === undefined)
  )
    return (
      <>
        <TeamViewingHostSwitch open={picking} onOpenChange={setPicking} />
        <TeamReadFailed
          message={skillsReadFailed(configuration)}
          onRetry={() => {
            void shipped.refetch();
            void props.list.refetch();
            void props.deleted.refetch();
          }}
        />
      </>
    );
  if (scope.viewingHost === null || shipped.data?.outcome === "not_served")
    return (
      <>
        <TeamViewingHostPicker open={picking} onOpenChange={setPicking} />
        <TeamContentNeedsHost
          content="skills"
          teamName={configuration}
          onPickHost={() => setPicking(true)}
        />
      </>
    );
  if (
    shipped.data === undefined ||
    props.list.data === undefined ||
    props.deleted.data === undefined
  )
    return <MutedAgentSpinner />;
  return (
    <BuiltInList
      environmentId={props.environmentId}
      list={props.list.data}
      rows={builtInRows(
        shipped.data.skills,
        props.list.data.skills,
        props.deleted.data,
      )}
      client={scope.client}
      open={props.open}
      onOpen={props.onOpen}
      onOpenSkill={props.onOpenSkill}
      onRemoved={props.onRemoved}
    />
  );
}

function BuiltInList(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly rows: readonly BuiltInRow[];
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly open: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList | null) => void;
  readonly onOpenSkill: (skill: ListedSkill) => void;
  readonly onRemoved: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const [changed, setChanged] = useState(false);
  const [search, setSearch] = useState("");
  const changedRows = props.rows.filter(
    (row) => row.skill !== null && row.skill.inUse !== null,
  );
  const openName = props.open?.kind === "built-in" ? props.open.name : null;
  const chosen = props.rows.find((row) => row.name === openName);
  const { onOpen } = props;
  useEffect(() => {
    if (openName !== null && chosen === undefined) onOpen(null);
  }, [chosen, openName, onOpen]);
  return (
    <div className="flex flex-col gap-4">
      <NeedsApproval
        skills={props.list.skills}
        personal={personal}
        onOpenSkill={props.onOpenSkill}
        onOpenReview={(skillId, version) =>
          props.onOpen({ kind: "review", skillId, version })
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <SkillSearch value={search} onChange={setSearch} />
        <Button
          type="button"
          variant="outline"
          size="pill"
          aria-pressed={!changed}
          onClick={() => setChanged(false)}
        >
          All {props.rows.length}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="pill"
          aria-pressed={changed}
          onClick={() => setChanged(true)}
        >
          Changed {changedRows.length}
        </Button>
      </div>
      <BuiltInEntries
        rows={(changed ? changedRows : props.rows).filter((row) =>
          `${row.name} ${row.description}`
            .toLocaleLowerCase()
            .includes(search.trim().toLocaleLowerCase()),
        )}
        onOpen={(name) => props.onOpen({ kind: "built-in", name })}
      />
      {chosen === undefined ? null : (
        <BuiltInOpen
          key={chosen.name}
          row={chosen}
          environmentId={props.environmentId}
          reviewer={props.list.reviewer}
          client={props.client}
          onClose={() => props.onOpen(null)}
          onRemoved={props.onRemoved}
          onReview={(skill, change) =>
            props.onOpen({
              kind: "review",
              skillId: skill.skillId,
              version: change.version,
            })
          }
        />
      )}
    </div>
  );
}

function BuiltInEntries(props: {
  readonly rows: readonly BuiltInRow[];
  readonly onOpen: (name: string) => void;
}): ReactNode {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-border/60">
      {props.rows.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground">No skills match.</p>
      ) : (
        props.rows.map((row) => (
          <BuiltInEntry
            key={row.name}
            row={row}
            onOpen={() => props.onOpen(row.name)}
          />
        ))
      )}
    </div>
  );
}

function BuiltInEntry(props: {
  readonly row: BuiltInRow;
  readonly onOpen: () => void;
}): ReactNode {
  const skill = props.row.skill;
  const waiting = skill?.waiting ?? [];
  const waitingText = waiting.some((change) => change.by.traycer)
    ? "Traycer has an update."
    : "A change is waiting.";
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className="flex min-w-0 items-center gap-3 border-t border-border/60 px-3 py-2 text-left first:border-t-0 hover:bg-foreground/5"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {waiting.length === 0 ? null : (
          <TooltipWrapper
            label={waitingText}
            side="top"
            sideOffset={undefined}
            align="center"
          >
            <span>
              <span
                aria-hidden
                className="block size-1.5 shrink-0 rounded-full bg-info"
              />
              <span className="sr-only">{waitingText}</span>
            </span>
          </TooltipWrapper>
        )}
        <span className="truncate font-medium">{props.row.name}</span>
        {(skill?.frozen ?? true) ? (
          <TooltipWrapper
            label={FROZEN_LOCK_TOOLTIP}
            side="top"
            sideOffset={undefined}
            align="center"
          >
            <Lock aria-label="Frozen" className="size-3 shrink-0" />
          </TooltipWrapper>
        ) : null}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {props.row.description}
      </span>
      {skill !== null && skill.inUse !== null ? (
        <>
          <TooltipWrapper
            label="No longer updates with the app. Traycer's updates need approval."
            side="top"
            sideOffset={undefined}
            align="end"
          >
            <span>Changed</span>
          </TooltipWrapper>
          <BuiltInAge at={skill.inUse.changedAt} />
        </>
      ) : null}
    </button>
  );
}

function BuiltInAge(props: { readonly at: number }): ReactNode {
  const age = useCompactRelativeTime(props.at);
  return (
    <span className="text-ui-xs text-muted-foreground tabular-nums">{age}</span>
  );
}

function BuiltInOpen(props: {
  readonly row: BuiltInRow;
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  readonly onReview: (skill: ListedSkill, change: WaitingChange) => void;
}): ReactNode {
  const skill = props.row.skill;
  if (skill !== null && skill.inUse !== null)
    return (
      <SkillDialog
        environmentId={props.environmentId}
        skill={skill}
        onClose={props.onClose}
        onRemoved={props.onRemoved}
        onReview={(change) => props.onReview(skill, change)}
      />
    );
  return (
    <BuiltInFollowingDialog
      environmentId={props.environmentId}
      name={props.row.name}
      skill={skill}
      reviewer={props.reviewer}
      client={props.client}
      onClose={props.onClose}
      onRemoved={props.onRemoved}
      onReview={(change) => {
        if (skill !== null) props.onReview(skill, change);
      }}
    />
  );
}
