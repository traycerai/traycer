import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bot, ExternalLink } from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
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
  HISTORY_EVENTS,
  READ_SKILL_FAILED,
  RESTORE_STOPS_FOLLOWING_TITLE,
  UNAVAILABLE_WHILE_FROZEN,
  UNAVAILABLE_WHILE_WAITING,
  derivedFromLine,
  restoreStopsFollowingDescription,
} from "./skill-dialog-words";
import type {
  ListedSkill,
  SavedByAgent,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import { historyEntries, type HistoryEntry } from "./skill-history-entries";
import { useComparedChange } from "./skill-version-change";
import { SkillVersionComparison } from "./skill-version-comparison";
import { unavailableAria } from "./unavailable-aria";

const OPEN_IN_CHAT = "Open in chat";

/**
 * A listed skill's History, with "Restore this version" on an entry the
 * person may go back to. `openedAt`: the version a chat's card asked for.
 */
export function SkillHistoryTab(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  readonly canRestore: boolean;
  readonly openedAt: string | null;
  readonly onClose: () => void;
  /**
   * What turns a dialog showing Traycer's own to the owner's copy once a
   * restore here makes it a change of its own; null where the dialog shows
   * the copy already.
   */
  readonly onRestoredChange: ((version: string) => void) | null;
}): ReactNode {
  const { skill } = props;
  const changeable = changeableSkill(skill);
  return (
    <SkillHistory
      environmentId={props.environmentId}
      skillId={skill.skillId}
      owner={skill.owner}
      inUseVersion={skill.inUse?.version ?? skill.shared ?? ""}
      markerVersion={skill.builtIn?.settled ?? null}
      builtInCopy={skill.builtIn !== null}
      openedAt={props.openedAt}
      restore={
        changeable === null
          ? null
          : {
              skill: changeable,
              available: props.canRestore,
              unavailable: restoreUnavailable(skill),
              confirmStopsFollowing:
                skill.mode === "auto_update" && skill.reviewer,
              personal: skill.owner.kind === "user",
              markerVersion:
                skill.builtIn?.settled ?? skill.source?.settled ?? null,
              onRestored: (restored) => {
                if (skill.builtIn?.settled === restored) props.onClose();
                else props.onRestoredChange?.(restored);
              },
            }
      }
    />
  );
}

/** Why "Restore this version" is off on the skill; null while it is offered. */
function restoreUnavailable(skill: ListedSkill): string | null {
  if (skill.mode === "frozen") return UNAVAILABLE_WHILE_FROZEN;
  return skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
}

/**
 * What "Restore this version" writes to: the skill as it can change, whether
 * the person may restore now, what about the skill turns it off, which draws
 * it off and says so, and what follows a restore.
 */
type RestoreTarget = {
  readonly skill: ChangeableSkill;
  readonly available: boolean;
  readonly unavailable: string | null;
  readonly confirmStopsFollowing: boolean;
  readonly personal: boolean;
  readonly markerVersion: string | null;
  readonly onRestored: (version: string) => void;
};

/**
 * A skill's History: its entries, newest first, and what the chosen one
 * changed. It opens on the entry for `openedAt`, the version itself or the
 * waiting change it accepted, and otherwise on the newest. `restore` offers
 * "Restore this version" beside a version the skill can go back to; null
 * where it cannot.
 */
export function SkillHistory(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly inUseVersion: string;
  readonly markerVersion: string | null;
  readonly builtInCopy?: boolean;
  readonly openedAt: string | null;
  readonly restore: RestoreTarget | null;
}): ReactNode {
  const history = useSkillHistoryQuery(props.environmentId, props.skillId);
  const [chosenVersion, setChosenVersion] = useState<string | null>(null);
  const openedEntry = useRef<HTMLLIElement>(null);
  const read = history.data;
  const drawn =
    read === null || read === undefined
      ? null
      : {
          ...historyEntries(read, props.inUseVersion, props.markerVersion),
          derivedFrom: read.derivedFrom,
        };
  const opened =
    props.openedAt === null
      ? undefined
      : drawn?.entries.find(
          (entry) =>
            entry.version === props.openedAt ||
            entry.request === props.openedAt,
        );
  // Once History has drawn the entry asked for, it is brought into view: on
  // a long History it may sit far below the newest.
  const openedVersion = opened?.version;
  useEffect(() => {
    if (openedVersion !== undefined)
      openedEntry.current?.scrollIntoView({ block: "nearest" });
  }, [openedVersion]);
  // Null is a refusal stored in place of the versions, so a later transport
  // failure has nothing authorized to put back, including after this tab
  // remounts. A transport failure of a read that had versions leaves them.
  // A cold read, with nothing stored, still offers Retry.
  if (drawn === null) {
    if (read === null || history.isError)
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
  const { entries, currentVersion, createdVersion } = drawn;
  const chosen =
    entries.find((entry) => entry.version === chosenVersion) ??
    opened ??
    entries.at(0);
  const derivedFrom =
    drawn.derivedFrom === null ? null : derivedFromLine(drawn.derivedFrom);
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-10">
      <ol className="flex max-h-[25dvh] shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 p-2 sm:col-span-3 sm:max-h-none sm:border-e sm:border-b-0">
        {entries.map((entry) => (
          // The open icon sits over the entry's corner, outside its button:
          // a button may not hold another.
          <li
            key={entry.version}
            ref={entry === opened ? openedEntry : undefined}
            className="relative"
          >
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
          <ChosenEntry
            key={chosen.version}
            environmentId={props.environmentId}
            skillId={props.skillId}
            owner={props.owner}
            builtInCopy={props.builtInCopy ?? props.markerVersion !== null}
            entry={chosen}
            restore={chosen.version === currentVersion ? null : props.restore}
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
        {/* The marks wrap as one, so Created never sits alone under Current. */}
        {props.current || props.created ? (
          <span className="flex shrink-0 items-center gap-1.5">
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

/**
 * What History says of the chosen entry: a removal or a restore, which it
 * was; a version, what it changed, with "Restore this version" beside it
 * where `restore` allows.
 */
function ChosenEntry(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly builtInCopy: boolean;
  readonly entry: HistoryEntry;
  readonly restore: RestoreTarget | null;
}): ReactNode {
  const { entry } = props;
  if (entry.event !== null)
    return (
      <p className="text-muted-foreground">
        {HISTORY_EVENTS[entry.event].said}
      </p>
    );
  const confirmStopsFollowing =
    props.restore !== null &&
    props.restore.confirmStopsFollowing &&
    (entry.customized ?? entry.version !== props.restore.markerVersion);
  return (
    <EntryComparison
      environmentId={props.environmentId}
      skillId={props.skillId}
      owner={props.owner}
      builtInCopy={props.builtInCopy}
      beforeVersion={entry.beforeVersion}
      version={entry.version}
      action={
        props.restore === null ? null : (
          <RestoreThisVersion
            environmentId={props.environmentId}
            skill={props.restore.skill}
            version={entry.version}
            available={props.restore.available}
            unavailable={props.restore.unavailable}
            confirmStopsFollowing={confirmStopsFollowing}
            personal={props.restore.personal}
            onRestored={props.restore.onRestored}
          />
        )
      }
    />
  );
}

/** What the chosen entry changed against its preceding shared version. */
function EntryComparison(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly builtInCopy: boolean;
  readonly beforeVersion: string | null;
  readonly version: string;
  readonly action: ReactNode;
}): ReactNode {
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skillId,
    beforeVersion: props.beforeVersion,
    afterVersion: props.version,
    keepPlaces: false,
    builtInCopy: props.builtInCopy,
  });
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={{ skillId: props.skillId, owner: props.owner }}
      compared={compared}
      headings={HISTORY_DIFF_HEADINGS}
      movedAs="sentence"
      readFailed={READ_SKILL_FAILED}
      // A server from before History marked removals draws one as a version,
      // and a removal is never one to go back to.
      action={
        compared.kind === "read" && !compared.change.gone ? props.action : null
      }
      entryFileWhole
      onDrawn={undefined}
    />
  );
}

/**
 * History stays on the version restored from; the new one lands on top.
 * Where the skill turns it off it is drawn off and says why
 * (`unavailableAria`), and restores nothing.
 */
function RestoreStopsFollowingDialog(props: {
  readonly personal: boolean;
  readonly pending: boolean;
  readonly confirmDisabled: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onCancel();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
      >
        <div className="flex flex-col gap-1.5 p-5">
          <DialogTitle className="wrap-anywhere">
            {RESTORE_STOPS_FOLLOWING_TITLE}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {restoreStopsFollowingDescription(props.personal)}
          </DialogDescription>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="default-touch"
            disabled={props.pending}
            onClick={props.onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="default-touch"
            disabled={props.confirmDisabled}
            onClick={props.onConfirm}
          >
            {props.pending ? <MutedAgentSpinner /> : null}
            Restore
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RestoreThisVersion(props: {
  readonly environmentId: string;
  readonly skill: ChangeableSkill;
  readonly version: string;
  readonly available: boolean;
  readonly unavailable: string | null;
  readonly confirmStopsFollowing: boolean;
  readonly personal: boolean;
  readonly onRestored: (version: string) => void;
}): ReactNode {
  const [confirmTarget, setConfirmTarget] = useState<{
    readonly base: string;
  } | null>(null);
  const restore = useSkillRestore(props.environmentId, props.skill, (request) =>
    props.onRestored(request.version),
  );
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const reason = props.unavailable;
  const canRestore = props.available && reason === null;
  // Keep the confirmation open across brief background list refreshes
  // (`props.available` temporarily false while `storeStatus === "reading"`),
  // disabling only the Restore button meanwhile, and close it if the skill
  // turns restoring off or no longer needs the notice.
  const showConfirm =
    confirmTarget !== null &&
    (restore.isPending || (props.confirmStopsFollowing && reason === null));
  if (confirmTarget !== null && !showConfirm) setConfirmTarget(null);
  const activeConfirm = showConfirm ? confirmTarget : null;
  const runRestore = (base: string): void => {
    if (!canRestore) return;
    restore.mutate(
      { base, version: props.version },
      { onSettled: () => setConfirmTarget(null) },
    );
  };
  return (
    <>
      <TooltipWrapper
        label={reason}
        side="top"
        sideOffset={undefined}
        align="end"
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={reason === null && (writing || !props.available)}
          {...unavailableAria(reason)}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (!canRestore) return;
            if (props.confirmStopsFollowing)
              setConfirmTarget({ base: props.skill.base });
            else runRestore(props.skill.base);
          }}
        >
          {restore.isPending ? <MutedAgentSpinner /> : null}
          Restore this version
        </Button>
      </TooltipWrapper>
      {activeConfirm !== null ? (
        <RestoreStopsFollowingDialog
          personal={props.personal}
          pending={restore.isPending}
          confirmDisabled={writing || !canRestore}
          onCancel={() => setConfirmTarget(null)}
          onConfirm={() => runRestore(activeConfirm.base)}
        />
      ) : null}
    </>
  );
}
