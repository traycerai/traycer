import { useState, type ReactNode } from "react";
import { ChevronRight, XIcon } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import {
  useSkillHistoryQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillHistory,
  SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import { cn } from "@/lib/utils";
import {
  isAlone,
  isGone,
  nameOf,
  type HistoryEntry,
  type HistoryItem,
} from "./history-entries";
import { DoneBy, OpenPullRequest } from "./history-row";
import { RowAge } from "./row-age";
import { RestoreAll, RestoreDeleted, type Restorable } from "./restore-skill";
import {
  READ_CHANGE_FAILED,
  whyLine,
  type DiffHeadings,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import {
  useComparedChange,
  useComparedChangesReadAhead,
} from "./skill-version-change";
import { MovedChips, SkillVersionComparison } from "./skill-version-comparison";

/** How many of an entry's skills have their change read before it is opened: about what the list shows without scrolling. */
const CHANGES_READ_AHEAD = 6;

/**
 * What a row of History stands for: the change it made, or the skills it was
 * about, each with its own. Nothing here waits, so there is nothing to decide;
 * Restore brings back what is still deleted.
 */
export function HistoryChangeDialog(props: {
  readonly environmentId: string;
  readonly entry: HistoryEntry;
  /** Opens the skill as it is now; null where it is no longer here. */
  readonly openerOf: (item: HistoryItem) => (() => void) | null;
  readonly onClose: () => void;
}): ReactNode {
  const { environmentId, entry } = props;
  const { items } = entry;
  const alone = isAlone(entry);
  const deleted = items.flatMap((item) => restorable(item) ?? []);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn(
          "flex flex-col overflow-hidden",
          items.some(({ change }) => change !== null)
            ? // One height, as the review of a change, which shows the same
              // comparison. Else the box moves under the pointer when the text
              // arrives and with each file chosen.
              "h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,52rem,var(--safe-area-width))] sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
            : "max-h-[min(86dvh,44rem)] w-[min(92vw,36rem,var(--safe-area-width))] sm:max-w-[min(92vw,36rem,var(--safe-area-width))]",
        )}
      >
        <div className="flex min-w-0 shrink-0 items-start gap-x-2.5 py-3 ps-5 pe-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <DialogTitle className="wrap-anywhere">
              {nameOf(entry, "")}
            </DialogTitle>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-muted-foreground">
              <span className="text-foreground wrap-anywhere">
                {entry.said}
              </span>
              <span aria-hidden>·</span>
              <DoneBy author={entry.by} />
              <span aria-hidden>·</span>
              <span className="tabular-nums">
                <RowAge at={entry.at} />
              </span>
            </p>
          </div>
          <DialogClose asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              aria-label="Close"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-4">
          {alone ? (
            <Change environmentId={environmentId} item={items[0]} />
          ) : (
            <SkillsOfEntry
              environmentId={environmentId}
              entry={entry}
              openerOf={props.openerOf}
            />
          )}
        </div>
        {deleted.length > (alone ? 0 : 1) ? (
          <DialogFooter
            ref={keepNoticesAbove}
            className="flex-row items-center justify-end"
          >
            {alone ? (
              <RestoreDeleted
                environmentId={environmentId}
                deleted={deleted[0]}
                amongOthers={false}
              />
            ) : (
              <RestoreAll environmentId={environmentId} deleted={deleted} />
            )}
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Null for what is not deleted, or not any more. */
function restorable(item: HistoryItem): Restorable | null {
  if (item.skill === null || !isGone(item)) return null;
  const { undo } = item;
  return { ...item.skill, restore: undo?.state === "open" ? undo : null };
}

function SkillsOfEntry(props: {
  readonly environmentId: string;
  readonly entry: HistoryEntry;
  readonly openerOf: (item: HistoryItem) => (() => void) | null;
}): ReactNode {
  const { environmentId, entry } = props;
  useComparedChangesReadAhead(
    environmentId,
    entry.items.slice(0, CHANGES_READ_AHEAD).flatMap(({ skill, change }) =>
      skill === null || change === null || change.view.after === null
        ? []
        : [
            {
              skillId: skill.skillId,
              beforeVersion: change.view.before,
              version: change.view.after,
            },
          ],
    ),
  );
  return (
    <ul className="shrink-0 overflow-hidden rounded-lg border border-border/60 text-ui-sm">
      {entry.items.map((item) => (
        <SkillOfEntry
          key={item.key}
          environmentId={environmentId}
          item={item}
          became={becameOf(item, entry, props.openerOf(item) !== null)}
          onOpenSkill={props.openerOf(item)}
        />
      ))}
    </ul>
  );
}

/** What became of one of the skills; empty where it is said over the list, the same for all. */
function becameOf(
  { among, undo }: HistoryItem,
  { said }: HistoryEntry,
  isHere: boolean,
): string {
  if (undo?.state === "done" && isHere) return "Restored";
  return among === said ? "" : among;
}

/** One of several skills: its change opens below it, and the skill itself where no text and no place changed. */
function SkillOfEntry(props: {
  readonly environmentId: string;
  readonly item: HistoryItem;
  /** What became of it, where that is not said over the list. */
  readonly became: string;
  readonly onOpenSkill: (() => void) | null;
}): ReactNode {
  const { environmentId, item, became, onOpenSkill } = props;
  const [shown, setShown] = useState(false);
  const deleted = restorable(item);
  const onPress =
    item.change === null ? onOpenSkill : () => setShown((was) => !was);
  return (
    <li className="border-t border-border/60 first:border-t-0">
      <div
        className={cn(
          "relative flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1",
          onPress !== null && "hover:bg-foreground/5",
        )}
      >
        <span className="flex min-w-0 flex-1 basis-40 items-center gap-1.5 font-medium">
          {item.change === null ? null : (
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                shown && "rotate-90",
              )}
            />
          )}
          {onPress === null ? (
            <span className="min-w-0 truncate">{item.name}</span>
          ) : (
            // Its press area is the whole row.
            <button
              type="button"
              aria-expanded={item.change === null ? undefined : shown}
              onClick={onPress}
              className="min-w-0 truncate text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
            >
              {item.name}
            </button>
          )}
        </span>
        {became === "" ? null : (
          <span className="min-w-0 wrap-anywhere text-muted-foreground">
            {became}
          </span>
        )}
        {item.pullRequest === null && deleted === null ? null : (
          <span className="relative z-10 flex items-center gap-1.5">
            {item.pullRequest === null ? null : (
              <OpenPullRequest pullRequest={item.pullRequest} />
            )}
            {deleted === null ? null : (
              <RestoreDeleted
                environmentId={environmentId}
                deleted={deleted}
                amongOthers
              />
            )}
          </span>
        )}
      </div>
      {shown ? (
        // One height, or what is below moves with each file chosen.
        <div className="flex h-[min(60dvh,28rem)] flex-col border-t border-border/60 p-3">
          <Change environmentId={environmentId} item={item} />
        </div>
      ) : null}
    </li>
  );
}

/** The skill just before the change beside the version the change made, or only as it was where nothing of it is left. */
function Change(props: {
  readonly environmentId: string;
  readonly item: HistoryItem;
}): ReactNode {
  const { skill, change, decided } = props.item;
  if (skill === null || change === null) return null;
  const { view, headings } = change;
  if (view.after !== null)
    return (
      <ChangeComparison
        environmentId={props.environmentId}
        skill={skill}
        before={view.before}
        after={view.after}
        headings={headings}
        declined={decided === "declined"}
      />
    );
  const was = {
    environmentId: props.environmentId,
    skill,
    version: view.before,
    heading: headings.before,
  };
  return view.deletion === null ? (
    <WasHere {...was} why={null} />
  ) : (
    <WasDeleted {...was} deletion={view.deletion} />
  );
}

interface ChangedSkill {
  readonly skillId: string;
  readonly owner: SkillOwner;
}

/** The skill just before the change beside the version the change made. */
function ChangeComparison(props: {
  readonly environmentId: string;
  readonly skill: ChangedSkill;
  readonly before: string | null;
  readonly after: string;
  readonly headings: DiffHeadings;
  /** `after` never came into use. */
  readonly declined: boolean;
}): ReactNode {
  const compared = useComparedChange({
    environmentId: props.environmentId,
    skillId: props.skill.skillId,
    beforeVersion: props.before,
    afterVersion: props.after,
    keepPlaces: false,
  });
  // An approved change can take the skill away from here, which its line does
  // not say.
  if (
    compared.kind === "failed" &&
    compared.notHere &&
    !props.declined &&
    props.before !== null
  )
    return (
      <WasHere
        environmentId={props.environmentId}
        skill={props.skill}
        version={props.before}
        heading={props.headings.before}
        why={null}
      />
    );
  return (
    <SkillVersionComparison
      environmentId={props.environmentId}
      skill={props.skill}
      compared={compared}
      headings={props.headings}
      movedAs="chips"
      framed={false}
      readFailed={READ_CHANGE_FAILED}
      action={null}
      entryFileWhole={false}
      onSettled={undefined}
    />
  );
}

interface WasHereProps {
  readonly environmentId: string;
  readonly skill: ChangedSkill;
  readonly version: string;
  readonly heading: string;
}

/** A deleted skill, with why, which whoever restores it wants to know. */
function WasDeleted({
  deletion,
  ...was
}: WasHereProps & { readonly deletion: string }): ReactNode {
  const history = useSkillHistoryQuery(was.environmentId, was.skill.skillId);
  // Why stands over the rest, and would push it down.
  if (history.isPending) return <MutedAgentSpinner />;
  return <WasHere {...was} why={whyDeleted(history.data ?? null, deletion)} />;
}

/** What the agent said that deleted it or asked to. A person's press gives no reason of its own. */
function whyDeleted(
  history: SkillHistory | null,
  deletion: string,
): string | null {
  const removal = history?.versions.find(({ version }) => version === deletion);
  if (removal === undefined) return null;
  const { by, reason } =
    removal.settled?.took === "request" ? removal.settled : removal;
  return by.agent === null ? null : reason;
}

/** A skill removed or moved away: where it applied, and its text as it was. */
function WasHere(
  props: WasHereProps & {
    /** Why it is gone; null where nobody said. */
    readonly why: string | null;
  },
): ReactNode {
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skill.skillId,
    props.version,
  );
  const files = (
    <SkillFilesTab
      environmentId={props.environmentId}
      skillId={props.skill.skillId}
      version={version}
      renderText={null}
      drafted={[]}
    />
  );
  // Alone until it is read: where the skill applied comes with it, and would
  // push down whatever stood below its place.
  if (version.data === undefined) return files;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {props.why === null ? null : (
        <p className="max-h-[20dvh] shrink-0 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {whyLine(props.why)}
        </p>
      )}
      <MovedChips
        from={version.data.places}
        to={[]}
        owner={props.skill.owner}
      />
      <p className="shrink-0 text-ui-xs font-medium text-muted-foreground">
        {props.heading}
      </p>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border/60">
        {files}
      </div>
    </div>
  );
}
