import { useState, type ReactNode } from "react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { SkillStoreUnreachableError } from "@/lib/skill-store/skill-store-call";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useComparedVersions,
  useSkillHistoryQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  useSkillRestore,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { HISTORY_DIFF_HEADINGS, READ_SKILL_FAILED } from "./skill-dialog-words";
import type { SkillWithCopy } from "@/lib/skill-store/skill-store-answers";
import { historyEntries, type HistoryEntry } from "./skill-history-entries";
import { SkillVersionComparison } from "./skill-version-comparison";

export function SkillHistoryTab(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const history = useSkillHistoryQuery(
    props.environmentId,
    props.skill.skillId,
  );
  const [chosenVersion, setChosenVersion] = useState<string | null>(null);
  // A transport failure has no new answer, and neither does a read overtaken
  // by another account, so the history already shown stays. A refusal the
  // server actually gave is an answer: the cached names and reasons go. A
  // cold read, with nothing loaded, still offers Retry.
  const definitiveRefusal =
    history.isError &&
    !(history.error instanceof SkillStoreUnreachableError) &&
    !(history.error instanceof SupersededAuthEraError);
  if (history.data === undefined || definitiveRefusal) {
    if (history.isError)
      return (
        <div className="px-5 py-4">
          <TeamReadFailed
            message={READ_SKILL_FAILED}
            onRetry={() => void history.refetch()}
          />
        </div>
      );
    return (
      <div className="px-5 py-4">
        <MutedAgentSpinner />
      </div>
    );
  }
  const entries = historyEntries(history.data, props.skill.inUse.version);
  const chosenIndex = Math.max(
    0,
    entries.findIndex((entry) => entry.version === chosenVersion),
  );
  const chosen = entries.at(chosenIndex);
  // Restore moves only the shared copy, so it waits until nothing is waiting.
  const changeable = changeableSkill(props.skill);
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-10">
      <ol className="flex max-h-[25dvh] shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 p-2 sm:col-span-3 sm:max-h-none sm:border-e sm:border-b-0">
        {entries.map((entry) => (
          <li key={entry.version}>
            <HistoryEntryButton
              entry={entry}
              current={entry === entries.at(0)}
              chosen={entry === chosen}
              onChoose={() => setChosenVersion(entry.version)}
            />
          </li>
        ))}
      </ol>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col px-5 py-4 sm:col-span-7">
        {chosen === undefined ? null : (
          <EntryComparison
            key={chosen.version}
            environmentId={props.environmentId}
            skill={props.skill}
            beforeVersion={entries.at(chosenIndex + 1)?.version ?? null}
            version={chosen.version}
            action={
              changeable === null || chosenIndex === 0 ? null : (
                <RestoreThisVersion
                  environmentId={props.environmentId}
                  skill={changeable}
                  version={chosen.version}
                />
              )
            }
          />
        )}
      </div>
    </div>
  );
}

function HistoryEntryButton(props: {
  readonly entry: HistoryEntry;
  readonly current: boolean;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.entry.at);
  return (
    <button
      type="button"
      aria-pressed={props.chosen}
      onClick={props.onChoose}
      className="flex w-full flex-col gap-0.5 rounded-md p-2 text-left outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-foreground/8"
    >
      <span className="flex min-w-0 items-center gap-1.5 font-medium">
        <span className="truncate">{props.entry.who}</span>
        {props.current ? (
          <Badge variant="success" size="xs">
            Current
          </Badge>
        ) : null}
        <span className="shrink-0 text-ui-xs font-normal text-muted-foreground">
          {age}
        </span>
      </span>
      <span className="text-ui-xs wrap-anywhere text-muted-foreground">
        {props.entry.reason}
      </span>
      {props.entry.approvedBy === null ? null : (
        <span className="text-micro font-medium text-muted-foreground">
          Approved by {props.entry.approvedBy}
        </span>
      )}
    </button>
  );
}

/** What the chosen entry changed against the one below it. */
function EntryComparison(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly beforeVersion: string | null;
  readonly version: string;
  readonly action: ReactNode;
}): ReactNode {
  const versions = useComparedVersions(
    props.environmentId,
    props.skill.skillId,
    props.beforeVersion,
    props.version,
  );
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={props.skill}
      versions={versions}
      headings={HISTORY_DIFF_HEADINGS}
      readFailed={READ_SKILL_FAILED}
      action={props.action}
      onDrawn={undefined}
    />
  );
}

/** History stays on the version restored from; the new one lands on top. */
function RestoreThisVersion(props: {
  readonly environmentId: string;
  readonly skill: ChangeableSkill;
  readonly version: string;
}): ReactNode {
  const restore = useSkillRestore(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={writing}
      onClick={() =>
        restore.mutate({ base: props.skill.shared, version: props.version })
      }
    >
      {restore.isPending ? <MutedAgentSpinner /> : null}
      Restore this version
    </Button>
  );
}
