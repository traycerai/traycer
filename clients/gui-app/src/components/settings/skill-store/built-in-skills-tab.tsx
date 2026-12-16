import { useLayoutEffect, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Lock } from "lucide-react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamContentNeedsHost } from "@/components/settings/environment/team-content-needs-host";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { TeamViewingHostPicker } from "@/components/settings/environment/team-viewing-host-picker";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { HostRpcRegistry } from "@/lib/host";
import {
  builtInIdOf,
  type DeletedSkill,
  type ListedSkill,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import { FROZEN_LOCK_TOOLTIP } from "@/lib/skill-store/skill-store-words";
import { NeedsApproval, SkillSearch } from "./skill-list-tab";
import type { SkillListsStatus } from "./skill-list-model";
import type { OpenOverList } from "./skill-open-selection";
import { BuiltInFollowingDialog } from "./built-in-following-dialog";

type BuiltInTabProps = {
  readonly environmentId: string;
  readonly list: UseQueryResult<SkillList | null>;
  readonly deleted: UseQueryResult<readonly DeletedSkill[] | null>;
  readonly storeStatus: SkillListsStatus;
  readonly removedHere: readonly DeletedSkill[] | undefined;
  readonly currentDeleted: readonly DeletedSkill[] | undefined;
  readonly open: OpenOverList | null;
  readonly followingName: string | null;
  readonly writePending: boolean;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onSelectionChange: (selection: OpenOverList | null) => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
  readonly onRemoved: () => void;
};

type BuiltInRow = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly skill: ListedSkill | null;
};

function builtInRows(
  shipped: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string;
  }[],
  skills: readonly ListedSkill[],
  deleted: readonly DeletedSkill[],
): BuiltInRow[] {
  const removed = new Set(
    deleted.flatMap((skill) => {
      if (skill.builtInId !== null) return [skill.builtInId];
      return skill.builtIn ? [skill.name] : [];
    }),
  );
  const rows = new Map<string, BuiltInRow>();
  for (const skill of shipped)
    if (!removed.has(skill.id)) rows.set(skill.id, { ...skill, skill: null });
  for (const skill of skills) {
    if (skill.builtIn === null) continue;
    const id = builtInIdOf(skill.builtIn);
    if (skill.inUse === null && removed.has(id)) continue;
    const name = skill.builtIn.name;
    const existing = rows.get(id);
    if (
      existing === undefined &&
      skill.inUse === null &&
      skill.waiting.length === 0
    )
      continue;
    rows.set(id, {
      id,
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
  const hostUnavailable =
    scope.viewingHost === null
      ? scope.hosts.isSuccess
      : shipped.data?.outcome === "not_served";
  const { open, onSelectionChange, currentDeleted } = props;
  const deletedRefused = props.deleted.data === null;
  useLayoutEffect(() => {
    if (!hostUnavailable || deletedRefused) return;
    if (open?.kind === "built-in-waiting") {
      onSelectionChange({
        kind:
          currentDeleted === undefined ? "built-in-waiting-review" : "review",
        skillId: open.skillId,
        version: open.version,
      });
    } else if (open?.kind === "built-in" && open.fallbackReview !== undefined) {
      onSelectionChange(open.fallbackReview);
    }
  }, [
    hostUnavailable,
    deletedRefused,
    currentDeleted,
    open,
    onSelectionChange,
  ]);

  const failure = (
    <TeamReadFailed
      message={skillsReadFailed(configuration)}
      onRetry={() => {
        void shipped.refetch();
        void props.list.refetch();
        void props.deleted.refetch();
      }}
    />
  );
  const list = props.list.data ?? undefined;
  const hasStoreData = list !== undefined && props.removedHere !== undefined;
  const catalogFailed = scope.viewingHost !== null && shipped.isError;
  const readFailure =
    catalogFailed || props.storeStatus === "failed" ? failure : null;
  let body: ReactNode;
  if (scope.viewingHost === null || shipped.data?.outcome === "not_served") {
    body = (
      <>
        {readFailure}
        <TeamContentNeedsHost
          content="skills"
          teamName={configuration}
          onPickHost={() => setPicking(true)}
        />
      </>
    );
  } else if (shipped.data === undefined || !hasStoreData) {
    body = readFailure ?? <MutedAgentSpinner />;
  } else {
    body = (
      <>
        {readFailure}
        <BuiltInList
          environmentId={props.environmentId}
          list={list}
          rows={builtInRows(
            shipped.data.skills,
            list.skills,
            props.removedHere,
          )}
          client={scope.client}
          storeStatus={props.storeStatus}
          open={props.open}
          followingName={props.followingName}
          writePending={props.writePending}
          onOpen={props.onOpen}
          onSelectionChange={props.onSelectionChange}
          onOpenSkill={props.onOpenSkill}
          onRemoved={props.onRemoved}
        />
      </>
    );
  }
  return (
    <>
      <TeamViewingHostPicker
        open={picking}
        onOpenChange={setPicking}
        configurationName={configuration}
      />
      {body}
    </>
  );
}

function BuiltInList(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly rows: readonly BuiltInRow[];
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly storeStatus: SkillListsStatus;
  readonly open: OpenOverList | null;
  readonly followingName: string | null;
  readonly writePending: boolean;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onSelectionChange: (selection: OpenOverList | null) => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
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
  const query = search.trim().toLocaleLowerCase();
  const { onSelectionChange, followingName, writePending } = props;
  const followingRow = props.rows.find((row) => row.name === followingName);
  // Keep the detail open across the change in which copy supplies it.
  useLayoutEffect(() => {
    if (openName !== null && chosen === undefined) onSelectionChange(null);
    else if (followingName !== null) {
      if (followingRow !== undefined)
        onSelectionChange({ kind: "built-in", name: followingName });
      else if (writePending) onSelectionChange(null);
      else onSelectionChange({ kind: "gone" });
    }
  }, [
    chosen,
    openName,
    onSelectionChange,
    followingName,
    followingRow,
    writePending,
  ]);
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
          `${row.name} ${row.description}`.toLocaleLowerCase().includes(query),
        )}
        onOpen={(row) => {
          if (row.skill !== null && row.skill.inUse !== null)
            props.onOpen({ kind: "skill", skillId: row.skill.skillId });
          else props.onOpen({ kind: "built-in", name: row.name });
        }}
      />
      {chosen === undefined ? null : (
        <BuiltInFollowingDialog
          key={chosen.id}
          environmentId={props.environmentId}
          builtInId={chosen.id}
          name={chosen.name}
          skill={chosen.skill}
          reviewer={props.list.reviewer}
          storeStatus={props.storeStatus}
          client={props.client}
          onClose={() => props.onSelectionChange(null)}
          onRemoved={props.onRemoved}
          onReview={(change) => {
            if (chosen.skill !== null)
              props.onOpen({
                kind: "review",
                skillId: chosen.skill.skillId,
                version: change.version,
              });
          }}
        />
      )}
    </div>
  );
}

function BuiltInEntries(props: {
  readonly rows: readonly BuiltInRow[];
  readonly onOpen: (row: BuiltInRow) => void;
}): ReactNode {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-border/60">
      {props.rows.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground">No skills match.</p>
      ) : (
        props.rows.map((row) => (
          <BuiltInEntry
            key={row.id}
            row={row}
            onOpen={() => props.onOpen(row)}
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
