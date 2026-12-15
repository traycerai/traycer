import { useEffect, useState, type ReactNode } from "react";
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
import type {
  DeletedSkill,
  ListedSkill,
  SkillList,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { FROZEN_LOCK_TOOLTIP } from "@/lib/skill-store/skill-store-words";
import { NeedsApproval } from "./skill-list-tab";
import { SkillDialog } from "./skill-dialog";
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { BuiltInFollowingDialog } from "./built-in-following-dialog";

type BuiltInTabProps = {
  readonly environmentId: string;
  readonly list: UseQueryResult<SkillList | null>;
  readonly deleted: UseQueryResult<readonly DeletedSkill[]>;
  readonly openName: string | null;
  readonly onOpenName: (name: string | null) => void;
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
  const names = new Map(
    shipped.map((skill) => [skill.name, skill.description]),
  );
  for (const skill of skills)
    if (
      skill.builtIn !== null &&
      (skill.inUse !== null || skill.waiting.length > 0) &&
      !names.has(skill.builtIn.name)
    )
      names.set(skill.builtIn.name, skill.inUse?.description ?? "");
  return [...names]
    .filter(([name]) => !removed.has(name))
    .map(([name, description]) => ({
      name,
      description,
      skill: skills.find((skill) => skill.builtIn?.name === name) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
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
    props.list.data === null ||
    ((shipped.isError || props.list.isError || props.deleted.isError) &&
      (shipped.data === undefined ||
        props.list.data === undefined ||
        props.deleted.data === undefined))
  )
    return (
      <TeamReadFailed
        message={skillsReadFailed(configuration)}
        onRetry={() => {
          void shipped.refetch();
          void props.list.refetch();
          void props.deleted.refetch();
        }}
      />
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
      openName={props.openName}
      onOpenName={props.onOpenName}
    />
  );
}

function BuiltInList(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly rows: readonly BuiltInRow[];
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly openName: string | null;
  readonly onOpenName: (name: string | null) => void;
}): ReactNode {
  const { openName, onOpenName } = props;
  const personal = useConfigurationIsPersonal();
  const [changed, setChanged] = useState(false);
  const [review, setReview] = useState<{
    readonly skillId: string;
    readonly version: string;
  } | null>(null);
  const [ordinary, setOrdinary] = useState<string | null>(null);
  const changedRows = props.rows.filter(
    (row) => row.skill !== null && row.skill.inUse !== null,
  );
  const chosen = props.rows.find((row) => row.name === openName);
  useEffect(() => {
    if (openName !== null && chosen === undefined) {
      onOpenName(null);
    }
  }, [chosen, openName, onOpenName]);
  const selectedSkill =
    review === null
      ? null
      : (props.list.skills.find((skill) => skill.skillId === review.skillId) ??
        null);
  const selectedChange =
    selectedSkill?.waiting.find(
      (change) => change.version === review?.version,
    ) ?? null;
  const ordinarySkill = props.list.skills.find(
    (skill) => skill.skillId === ordinary,
  );
  const openReview = (skill: ListedSkill, change: WaitingChange): void => {
    props.onOpenName(null);
    setOrdinary(null);
    setReview({ skillId: skill.skillId, version: change.version });
  };
  return (
    <div className="flex flex-col gap-4">
      <NeedsApproval
        skills={props.list.skills}
        personal={personal}
        onOpenSkill={(skillId) => {
          const skill = props.list.skills.find(
            (entry) => entry.skillId === skillId,
          );
          if (skill?.builtIn !== null && skill?.builtIn !== undefined)
            props.onOpenName(skill.builtIn.name);
          else setOrdinary(skillId);
        }}
        onOpenReview={(skillId, version) => {
          props.onOpenName(null);
          setReview({ skillId, version });
        }}
      />
      <div className="flex gap-2">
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
        rows={changed ? changedRows : props.rows}
        onOpen={props.onOpenName}
      />
      {chosen === undefined ? null : (
        <BuiltInOpen
          row={chosen}
          environmentId={props.environmentId}
          reviewer={props.list.reviewer}
          client={props.client}
          onClose={() => props.onOpenName(null)}
          onReview={openReview}
        />
      )}
      {ordinarySkill !== undefined && ordinarySkill.inUse !== null ? (
        <SkillDialog
          environmentId={props.environmentId}
          skill={ordinarySkill}
          onClose={() => setOrdinary(null)}
          onReview={(change) => openReview(ordinarySkill, change)}
        />
      ) : null}
      {selectedSkill !== null && selectedChange !== null ? (
        <SkillChangeReviewDialog
          environmentId={props.environmentId}
          skill={selectedSkill}
          change={selectedChange}
          onClose={() => setReview(null)}
        />
      ) : null}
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
        {skill === null || skill.inUse === null
          ? props.row.description
          : (skill.inUse.description ?? "")}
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
  readonly onReview: (skill: ListedSkill, change: WaitingChange) => void;
}): ReactNode {
  const skill = props.row.skill;
  if (skill !== null && skill.inUse !== null)
    return (
      <SkillDialog
        environmentId={props.environmentId}
        skill={skill}
        onClose={props.onClose}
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
      onReview={(change) => {
        if (skill !== null) props.onReview(skill, change);
      }}
    />
  );
}
