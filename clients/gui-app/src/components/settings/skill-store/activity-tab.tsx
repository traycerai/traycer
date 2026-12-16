import { useEffect, useState, type ReactNode } from "react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSkillSeenMutation } from "@/hooks/skill-store/use-skill-seen-mutation";
import { useSkillActivityQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  ACTIVITY_PERIODS,
  OPENING_PERIOD,
  SINCE_SEEN,
  activityAuthors,
  activitySummary,
  isNewChange,
  noChangesIn,
  type ActivityPeriod,
} from "@/lib/skill-store/skill-activity";
import type { ActivitySkill } from "@/lib/skill-store/skill-store-answers";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";
import {
  acknowledgeSettingsOpenIntent,
  useSkillActivityAsked,
} from "@/stores/tabs/settings-open-intent-store";
import { ActivityChangeDialog } from "./activity-change-dialog";
import { InfoTip } from "./info-tip";
import { listedForPick, listedRows } from "./skill-list-model";
import type { OpenOverList } from "./skill-open-selection";
import type { PickListing } from "./use-pick-listing";

/** A person who never looked has seen nothing: every change of someone else's is new. */
const NEVER_SEEN = Number.NEGATIVE_INFINITY;

/**
 * The Activity tab: one row per skill the pick lists that changed over the
 * chosen period, whoever changed it. Rows new to the person come first, with
 * a dot, then the rest, each group newest first.
 */
export function ActivityTab(props: {
  readonly pick: SkillsPick;
  readonly listing: PickListing;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  // What is new, and the seen moment the tab moves, are one environment's.
  return (
    <EnvironmentActivity
      key={props.pick.environment.environmentId}
      pick={props.pick}
      listing={props.listing}
      onOpen={props.onOpen}
    />
  );
}

function EnvironmentActivity(props: {
  readonly pick: SkillsPick;
  readonly listing: PickListing;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { pick } = props;
  const { environmentId } = pick.environment;
  const [period, setPeriod] = useState<ActivityPeriod>(OPENING_PERIOD);
  const read = useSkillActivityQuery(environmentId, {
    kind: "hours",
    hours: period.hours,
  });
  // Decided once per visit, from the first answer read after the tab opened:
  // one kept from an earlier visit predates the seen moment that visit moved,
  // and would mark again what was already shown.
  const [newAfter, setNewAfter] = useState<number | undefined>(undefined);
  if (
    newAfter === undefined &&
    read.isFetchedAfterMount &&
    read.isSuccess &&
    read.data !== null
  )
    setNewAfter(read.data.seenUpTo ?? NEVER_SEEN);
  const shown =
    newAfter === undefined || read.data === undefined || read.data === null
      ? null
      : read.data;
  // Whatever answer is on screen has been looked at, so the seen moment
  // follows it, and leaving the tab leaves nothing more to mark.
  const { mutate: markSeen } = useSkillSeenMutation();
  const shownReadAt = shown?.readAt ?? null;
  useEffect(() => {
    if (shownReadAt !== null) markSeen({ environmentId, upTo: shownReadAt });
  }, [environmentId, markSeen, shownReadAt]);
  const [viewing, setViewing] = useState<ActivitySkill | null>(null);
  const opens = new Map<string, OpenOverList>(
    props.listing.list === undefined
      ? []
      : listedRows(props.listing.list.groups).flatMap((row) =>
          row.skill === null ? [] : [[row.skill.skillId, row.opens] as const],
        ),
  );
  const skills = (shown?.skills ?? [])
    .filter((skill) => listedForPick(pick, skill.places, skill.owner))
    .sort((a, b) => b.changes[0].at - a.changes[0].at);
  const isNew = (skill: ActivitySkill): boolean =>
    newAfter !== undefined &&
    skill.changes.some((change) => isNewChange(change, newAfter));
  const fresh = skills.filter(isNew);
  const rows = [...fresh, ...skills.filter((skill) => !isNew(skill))];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          value={String(period.hours)}
          onValueChange={(value) => {
            const chosen = ACTIVITY_PERIODS.find(
              (entry) => String(entry.hours) === value,
            );
            if (chosen !== undefined) setPeriod(chosen);
          }}
        >
          <SelectTrigger aria-label="Period" size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTIVITY_PERIODS.map((entry) => (
              <SelectItem key={entry.hours} value={String(entry.hours)}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <InfoTip
          label="One line per skill, however many times it changed. New ones come first, with a dot."
          mark="info"
          side="top"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ms-auto"
          disabled={shown === null || fresh.length === 0}
          onClick={() => {
            if (shown === null) return;
            setNewAfter(shown.readAt);
            markSeen({ environmentId, upTo: shown.readAt });
          }}
        >
          Mark all read
        </Button>
      </div>
      <ActivityBody
        environmentName={pick.environment.name}
        period={period}
        failed={read.data === null || (shown === null && read.isError)}
        reading={shown === null}
        onRetry={() => void read.refetch()}
      >
        {rows.map((skill) => (
          <ActivityRow
            key={skill.skillId}
            skill={skill}
            isNew={isNew(skill)}
            opens={opens.get(skill.skillId) ?? null}
            onOpen={props.onOpen}
            onView={() => setViewing(skill)}
          />
        ))}
      </ActivityBody>
      {viewing === null ? null : (
        <ActivityChangeDialog
          environmentId={environmentId}
          skill={viewing}
          period={period}
          opens={opens.get(viewing.skillId) ?? null}
          onOpen={props.onOpen}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

/** The rows, or why there are none: a failed read, one still on its way, or nothing changed in the period. */
function ActivityBody(props: {
  readonly environmentName: string;
  readonly period: ActivityPeriod;
  readonly failed: boolean;
  readonly reading: boolean;
  readonly onRetry: () => void;
  readonly children: readonly ReactNode[];
}): ReactNode {
  if (props.failed)
    return (
      <TeamReadFailed
        message={skillsReadFailed(props.environmentName)}
        onRetry={props.onRetry}
      />
    );
  if (props.reading)
    return (
      <p role="status" className="flex items-center">
        <MutedAgentSpinner />
      </p>
    );
  if (props.children.length === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {noChangesIn(props.period)}
      </p>
    );
  return (
    <div
      aria-label="Activity"
      className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60"
    >
      {props.children}
    </div>
  );
}

/**
 * One skill over the period: the dot when it is new, its name, which opens
 * it while the Skills tab lists it, what happened, who last changed it and
 * when, and View.
 */
function ActivityRow(props: {
  readonly skill: ActivitySkill;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onView: () => void;
}): ReactNode {
  const { skill, opens } = props;
  const age = useCompactRelativeTime(skill.changes[0].at);
  return (
    <div className="flex min-w-0 items-center gap-3 px-3 py-2">
      {/* Every row keeps the dot's slot, so names line up new or not. */}
      <span className="flex w-1.5 shrink-0">
        {props.isNew ? <NewDot words="New since you last looked" /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {opens === null ? (
          <span className="max-w-full min-w-0 truncate font-medium">
            {skill.name}
          </span>
        ) : (
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            className="max-w-full min-w-0"
            onClick={() => props.onOpen(opens)}
          >
            <span className="truncate">{skill.name}</span>
          </Button>
        )}
        <span className="max-w-full text-ui-xs text-muted-foreground wrap-anywhere">
          {activitySummary(skill)} · {activityAuthors(skill)} · {age}
        </span>
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        onClick={props.onView}
      >
        View
      </Button>
    </div>
  );
}

function NewDot(props: { readonly words: string }): ReactNode {
  return (
    <span className="flex shrink-0">
      <span aria-hidden className="size-1.5 rounded-full bg-info" />
      <span className="sr-only">{props.words}</span>
    </span>
  );
}

/**
 * The Activity label's dot, while another tab is open: a change someone else
 * made to a skill the pick lists, after the person last looked.
 */
export function ActivityTabDot(props: {
  readonly pick: SkillsPick;
  readonly activityOpen: boolean;
}): ReactNode {
  const { pick } = props;
  const sinceSeen = useSkillActivityQuery(
    pick.environment.environmentId,
    SINCE_SEEN,
  );
  const anyNew =
    sinceSeen.data?.skills.some(
      (skill) =>
        listedForPick(pick, skill.places, skill.owner) &&
        skill.changes.some((change) => !change.mine),
    ) ?? false;
  if (props.activityOpen || !anyNew) return null;
  return <NewDot words="New changes since you last looked" />;
}

/**
 * The bell's line asking the Skills page showing `environmentId` to open on
 * Activity: `onAsked` runs once for each such open, in the render that brings
 * it, so it wins over a reset to Skills made earlier in that render.
 */
export function useAskedActivity(
  environmentId: string,
  onAsked: () => void,
): void {
  const asked = useSkillActivityAsked(environmentId);
  const [answered, setAnswered] = useState<number | null>(null);
  if (asked !== null && asked !== answered) {
    setAnswered(asked);
    onAsked();
  }
  useEffect(() => {
    if (asked !== null) acknowledgeSettingsOpenIntent(asked);
  }, [asked]);
}
