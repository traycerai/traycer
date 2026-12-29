import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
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
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenSkillSaveInChat } from "@/hooks/skill-store/use-open-skill-save-in-chat";
import {
  useSkillHistoryQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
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
  LOCK_TOOLTIP_MEMBER,
  FROZEN_NO_RESTORE,
  READ_SKILL_FAILED,
  RESTORE_STOPS_FOLLOWING_TITLE,
  UNAVAILABLE_WHILE_WAITING,
  whyNameUnusable,
  derivedFromLine,
  restoreInRepository,
  restoreStopsFollowingDescription,
} from "./skill-dialog-words";
import {
  skillIsFollowed,
  type ListedSkill,
  type SavedByAgent,
  type SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import { ownerEnvironmentName } from "@/lib/skill-store/skill-store-words";
import { makerValue } from "./author-value";
import { historyEntries, type HistoryEntry } from "./skill-history-entries";
import {
  shiftLine,
  useComparedChange,
  useComparedChangesReadAhead,
} from "./skill-version-change";
import { SkillValueMark } from "./skill-value-mark";
import { SkillVersionComparison } from "./skill-version-comparison";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

const OPEN_IN_CHAT = "Open in chat";

/** How many of the newest entries are read before one is chosen: about what the list shows without scrolling. */
const ENTRIES_READ_AHEAD = 6;

/**
 * A listed skill's History, with "Restore this version" on an entry the
 * person may go back to. `openedAt`: the version a chat's card asked for.
 */
export function SkillHistoryTab(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  /** The skills listed with it, whose names a version of it cannot bring back. */
  readonly listed: readonly ListedSkill[];
  readonly openedAt: string | null;
  readonly onMissing: () => void;
}): ReactNode {
  const { skill } = props;
  const locked = useViewerLock();
  const changeable = changeableSkill(skill);
  return (
    <SkillHistory
      environmentId={props.environmentId}
      skillId={skill.skillId}
      owner={skill.owner}
      inUseVersion={skill.inUse?.version ?? skill.shared ?? ""}
      openedAt={props.openedAt}
      onMissing={props.onMissing}
      restore={
        changeable === null
          ? null
          : {
              skill: changeable,
              unavailable: restoreUnavailable(skill, locked),
              whyNameRefused: (name) =>
                name === changeable.name
                  ? null
                  : whyNameUnusable(name, { skills: props.listed }),
              confirmStopsFollowing: skill.mode === "auto_update",
              personal: skill.owner.kind === "user",
              markerVersion: skill.source?.settled ?? null,
            }
      }
    />
  );
}

/** Why "Restore this version" is off on the skill; null while it is offered. */
function restoreUnavailable(
  skill: ListedSkill,
  locked: string | null,
): string | null {
  if (!skill.reviewer) return LOCK_TOOLTIP_MEMBER;
  if (locked !== null) return locked;
  // Before Frozen: another mode would not let a followed one be restored here.
  if (skill.source !== null && skillIsFollowed(skill))
    return restoreInRepository(skill.source);
  if (skill.mode === "frozen") return FROZEN_NO_RESTORE;
  return skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
}

/**
 * What "Restore this version" writes to: the skill as it can change, what
 * about it turns the button off, which then says so, and whether a
 * restore stops it taking its repository's updates: any version but the
 * repository's own (`markerVersion`).
 */
type RestoreTarget = {
  readonly skill: ChangeableSkill;
  readonly unavailable: string | null;
  /** Why the skill cannot have a version's name again; null where it can. */
  readonly whyNameRefused: (name: string) => string | null;
  readonly confirmStopsFollowing: boolean;
  readonly personal: boolean;
  readonly markerVersion: string | null;
};

/**
 * A skill's History: its entries, newest first, and what the chosen one
 * changed. It opens on the entry for `openedAt`, the version itself or the
 * waiting change it accepted, and on the newest where that is null. Where it
 * has none for it, no other change stands in: `onMissing`. `restore` offers
 * "Restore this version" beside a version the skill can go back to; null
 * where it cannot.
 */
export function SkillHistory(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly inUseVersion: string;
  readonly openedAt: string | null;
  readonly onMissing: () => void;
  readonly restore: RestoreTarget | null;
}): ReactNode {
  const history = useSkillHistoryQuery(props.environmentId, props.skillId);
  const [chosenVersion, setChosenVersion] = useState<string | null>(null);
  const read = history.data;
  const drawn =
    read === null || read === undefined
      ? null
      : {
          ...historyEntries(read, props.inUseVersion),
          derivedFrom: read.derivedFrom,
        };
  const { opened, openedEntry, isMissing } = useOpenedEntry({
    history,
    entries: drawn?.entries,
    openedAt: chosenVersion === null ? props.openedAt : null,
    onMissing: props.onMissing,
  });
  useComparedChangesReadAhead(
    props.environmentId,
    (drawn?.entries.slice(0, ENTRIES_READ_AHEAD) ?? []).map(
      ({ beforeVersion, version }) => ({
        skillId: props.skillId,
        beforeVersion,
        version,
      }),
    ),
  );
  // Null is a refusal stored in place of the versions, so a later transport
  // failure has nothing authorized to put back, including after this tab
  // remounts. A transport failure of a read that had versions leaves them.
  // A cold read, with nothing stored, still offers Retry.
  if (drawn === null || isMissing) {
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
            entry={chosen}
            restore={chosen.version === currentVersion ? null : props.restore}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The entry for `openedAt`, undefined for null. `isMissing`: those read so far
 * do not have it, and once a read that ended does not either, `onMissing`.
 */
function useOpenedEntry(input: {
  readonly history: Pick<UseQueryResult, "isFetching" | "isError">;
  readonly entries: readonly HistoryEntry[] | undefined;
  readonly openedAt: string | null;
  readonly onMissing: () => void;
}): {
  readonly opened: HistoryEntry | undefined;
  readonly openedEntry: RefObject<HTMLLIElement | null>;
  readonly isMissing: boolean;
} {
  const { history, entries, openedAt } = input;
  const openedEntry = useRef<HTMLLIElement>(null);
  const opened =
    openedAt === null
      ? undefined
      : entries?.find(
          ({ version, request }) =>
            version === openedAt || request === openedAt,
        );
  // Once History has drawn the entry asked for, it is brought into view: on
  // a long History it may sit far below the newest.
  const openedVersion = opened?.version;
  useEffect(() => {
    if (openedVersion !== undefined)
      openedEntry.current?.scrollIntoView({ block: "nearest" });
  }, [openedVersion]);
  const isMissing =
    openedAt !== null &&
    entries !== undefined &&
    opened === undefined &&
    // A server that does not say which change an entry accepted may have it there.
    !entries.some(
      ({ approvedBy, request }) => approvedBy !== null && request === null,
    );
  const isKnown = isMissing && !history.isFetching && !history.isError;
  const sayMissing = useEffectEvent(input.onMissing);
  useEffect(() => {
    if (isKnown) sayMissing();
  }, [isKnown]);
  return { opened, openedEntry, isMissing };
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
  const { mark, label } = makerValue(props.entry.by);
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
          {mark === null ? null : <SkillValueMark mark={mark} />}
          <span className="truncate">{label}</span>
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
 * What the chosen entry did to the skill, with "Restore this version" beside
 * it where `restore` allows.
 */
function ChosenEntry(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly entry: HistoryEntry;
  readonly restore: RestoreTarget | null;
}): ReactNode {
  const { entry } = props;
  const confirmStopsFollowing =
    props.restore !== null &&
    props.restore.confirmStopsFollowing &&
    (entry.customized ?? entry.version !== props.restore.markerVersion);
  return (
    <EntryComparison
      environmentId={props.environmentId}
      skillId={props.skillId}
      owner={props.owner}
      entry={entry}
      action={
        props.restore === null ? null : (
          <RestoreThisVersion
            environmentId={props.environmentId}
            skill={props.restore.skill}
            version={entry.version}
            unavailable={props.restore.unavailable}
            whyNameRefused={props.restore.whyNameRefused}
            confirmStopsFollowing={confirmStopsFollowing}
            personal={props.restore.personal}
          />
        )
      }
    />
  );
}

/**
 * The chosen entry beside the shared version before it, under a line that says
 * what it did besides its files. A removal takes the whole text away and a
 * restore brings one, so a removed version counts as empty on either side.
 */
function EntryComparison(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly entry: HistoryEntry;
  readonly action: ReactNode;
}): ReactNode {
  const { entry } = props;
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skillId,
    beforeVersion: entry.beforeVersion,
    afterVersion: entry.version,
    keepPlaces: false,
  });
  const shift =
    compared.kind === "read"
      ? shiftLine(compared.change, ownerEnvironmentName(props.owner))
      : null;
  const said = entry.event === null ? shift : HISTORY_EVENTS[entry.event].said;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {said === null ? null : (
        <p className="shrink-0 text-muted-foreground">{said}</p>
      )}
      <SkillVersionComparison
        environmentId={props.environmentId}
        skill={{ skillId: props.skillId, owner: props.owner }}
        compared={compared}
        headings={HISTORY_DIFF_HEADINGS}
        movedAs={null}
        framed={false}
        readFailed={READ_SKILL_FAILED}
        // A server from before History marked removals draws one as a version,
        // and a removal is never one to go back to.
        action={
          compared.kind === "read" && !compared.change.gone
            ? props.action
            : null
        }
        entryFileWhole
        onSettled={undefined}
      />
    </div>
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
        <DialogFooter ref={keepNoticesAbove}>
          <Button
            type="button"
            variant="ghost"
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
  readonly unavailable: string | null;
  readonly whyNameRefused: (name: string) => string | null;
  readonly confirmStopsFollowing: boolean;
  readonly personal: boolean;
}): ReactNode {
  const [confirmTarget, setConfirmTarget] = useState<{
    readonly base: string;
  } | null>(null);
  const restore = useSkillRestore(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  // Read already, since the comparison beside it is on screen.
  const { data } = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.version,
  );
  const reason =
    props.unavailable ??
    (data === undefined ? null : props.whyNameRefused(data.name));
  // A skill that turns restoring off, or no longer needs the notice, closes
  // the confirmation.
  const showConfirm =
    confirmTarget !== null &&
    (restore.isPending || (props.confirmStopsFollowing && reason === null));
  if (confirmTarget !== null && !showConfirm) setConfirmTarget(null);
  const activeConfirm = showConfirm ? confirmTarget : null;
  const runRestore = (base: string): void => {
    if (reason !== null) return;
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
          disabled={reason === null && writing}
          {...unavailableAria(reason)}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (reason !== null) return;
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
          confirmDisabled={writing || reason !== null}
          onCancel={() => setConfirmTarget(null)}
          onConfirm={() => runRestore(activeConfirm.base)}
        />
      ) : null}
    </>
  );
}
