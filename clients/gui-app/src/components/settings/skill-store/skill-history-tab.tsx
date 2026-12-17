import { useState, type ReactNode } from "react";
import { Bot, ExternalLink } from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenSkillSaveInChat } from "@/hooks/skill-store/use-open-skill-save-in-chat";
import { useSkillHistoryQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  useSkillRestore,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  HISTORY_DIFF_HEADINGS,
  READ_SKILL_FAILED,
  derivedFromLine,
} from "./skill-dialog-words";
import type {
  ListedSkill,
  SavedByAgent,
} from "@/lib/skill-store/skill-store-answers";
import { historyEntries, type HistoryEntry } from "./skill-history-entries";
import { useComparedChange } from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";

const OPEN_IN_CHAT = "Open in chat";

export function SkillHistoryTab(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly canRestore: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const history = useSkillHistoryQuery(
    props.environmentId,
    props.skill.skillId,
  );
  const [chosenVersion, setChosenVersion] = useState<string | null>(null);
  // Null is a refusal stored in place of the versions, so a later transport
  // failure has nothing authorized to put back, including after this tab
  // remounts. A transport failure of a read that had versions leaves them.
  // A cold read, with nothing stored, still offers Retry.
  if (history.data === null || history.data === undefined) {
    if (history.data === null || history.isError)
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
  const { entries, currentVersion, createdVersion } = historyEntries(
    history.data,
    props.skill.inUse?.version ?? props.skill.shared ?? "",
    props.skill.builtIn?.settled ?? null,
  );
  const chosen =
    entries.find((entry) => entry.version === chosenVersion) ?? entries.at(0);
  const derivedFrom =
    history.data.derivedFrom === null
      ? null
      : derivedFromLine(history.data.derivedFrom);
  const changeable = changeableSkill(props.skill);
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-10">
      <ol className="flex max-h-[25dvh] shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 p-2 sm:col-span-3 sm:max-h-none sm:border-e sm:border-b-0">
        {entries.map((entry) => (
          // The open icon sits over the entry's corner, outside its button:
          // a button may not hold another.
          <li key={entry.version} className="relative">
            <HistoryEntryButton
              entry={entry}
              current={entry.version === currentVersion}
              created={entry.version === createdVersion}
              derivedFrom={
                entry.version === createdVersion ? derivedFrom : null
              }
              chosen={entry === chosen}
              onChoose={() => setChosenVersion(entry.version)}
            />
            {entry.chat === null ? null : <OpenInChat agent={entry.chat} />}
          </li>
        ))}
      </ol>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col px-5 py-4 sm:col-span-7">
        {chosen === undefined ? null : (
          <EntryComparison
            key={chosen.version}
            environmentId={props.environmentId}
            skill={props.skill}
            beforeVersion={chosen.beforeVersion}
            version={chosen.version}
            action={
              changeable === null ||
              chosen.version === currentVersion ? null : (
                <RestoreThisVersion
                  environmentId={props.environmentId}
                  skill={changeable}
                  version={chosen.version}
                  available={props.canRestore}
                  onRestored={(version) => {
                    if (props.skill.builtIn?.settled === version)
                      props.onClose();
                  }}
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
  readonly created: boolean;
  /** The oldest entry's "Derived from" line, or null. */
  readonly derivedFrom: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.entry.at);
  return (
    <button
      type="button"
      aria-pressed={props.chosen}
      onClick={props.onChoose}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-md p-2 text-left outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:bg-foreground/8",
        props.entry.chat === null ? null : "pr-8",
      )}
    >
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium">
        <span className="flex min-w-0 items-center gap-1">
          {props.entry.byAgent ? (
            <Bot
              aria-hidden
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span className="truncate">{props.entry.who}</span>
          <span className="shrink-0"> · {age}</span>
        </span>
        {props.current ? (
          <Badge variant="success" size="xs">
            Current
          </Badge>
        ) : null}
        {props.created ? (
          <Badge variant="muted" size="xs">
            Created
          </Badge>
        ) : null}
      </span>
      {props.derivedFrom === null ? null : (
        <span className="text-micro font-medium text-muted-foreground">
          {props.derivedFrom}
        </span>
      )}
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

/** The agent's chat, opened at the card its save left there. */
function OpenInChat(props: { readonly agent: SavedByAgent }): ReactNode {
  const openInChat = useOpenSkillSaveInChat();
  return (
    <TooltipWrapper
      label={OPEN_IN_CHAT}
      side="bottom"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        aria-label={OPEN_IN_CHAT}
        className="absolute top-1 right-1"
        onClick={() => openInChat(props.agent)}
      >
        <ExternalLink aria-hidden className="size-3.5" />
      </Button>
    </TooltipWrapper>
  );
}

/** What the chosen entry changed against its preceding shared version. */
function EntryComparison(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly beforeVersion: string | null;
  readonly version: string;
  readonly action: ReactNode;
}): ReactNode {
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.beforeVersion,
    afterVersion: props.version,
    keepPlaces: false,
  });
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={props.skill}
      compared={compared}
      headings={HISTORY_DIFF_HEADINGS}
      movedAs="sentence"
      readFailed={READ_SKILL_FAILED}
      action={
        compared.kind === "read" && !compared.change.gone ? props.action : null
      }
      entryFileWhole
      onDrawn={undefined}
    />
  );
}

/** History stays on the version restored from; the new one lands on top. */
function RestoreThisVersion(props: {
  readonly environmentId: string;
  readonly skill: ChangeableSkill;
  readonly version: string;
  readonly available: boolean;
  readonly onRestored: (version: string) => void;
}): ReactNode {
  const restore = useSkillRestore(props.environmentId, props.skill, (request) =>
    props.onRestored(request.version),
  );
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={writing || !props.available}
      onClick={() => {
        if (props.available)
          restore.mutate({ base: props.skill.base, version: props.version });
      }}
    >
      {restore.isPending ? <MutedAgentSpinner /> : null}
      Restore this version
    </Button>
  );
}
