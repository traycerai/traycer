import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal, XIcon } from "lucide-react";
import {
  useSkillHistoryQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { SettingsSegmentedControl } from "@/components/settings/controls/settings-segmented-control";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  changeableSkill,
  useSkillAppliesTo,
  useSkillFreeze,
  useSkillRemove,
  useSkillReset,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import type {
  Author,
  SkillDerivation,
  SkillOwner,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  RESET_TO_TRAYCERS,
  authorName,
  ownerEnvironmentName,
} from "@/lib/skill-store/skill-store-words";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { RestoreButton } from "./deleted-skills-tab";
import { InfoTip } from "./info-tip";
import {
  BUILT_IN_MARK,
  CUSTOMIZED_MARK,
  DERIVED_FROM_TOOLTIP,
  FROZEN,
  LOCK_TOOLTIP_ADMIN,
  LOCK_TOOLTIP_MEMBER,
  RESET_DESCRIPTION,
  SELF_EVOLVING,
  UNAVAILABLE_WHILE_WAITING,
  derivedFromLine,
  removeDescription,
  removeTitle,
  removedLine,
  resetTitle,
  waitingLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { SkillHistory, SkillHistoryTab } from "./skill-history-tab";
import { SkillHeaderAppliesTo } from "./skill-header-applies-to";
import type { DeletedRow, SkillListsStatus } from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";

function focusPanelRatherThanAppliesTo(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/**
 * The marks beside an opened skill's name. `builtIn`: a skill Traycer ships,
 * as the app has it or as this environment customized it; null for any other.
 * `derivedFrom`: the skill a copy started from, with what opens it, null
 * where it cannot be opened from here.
 */
export type SkillMarks = {
  readonly builtIn: "as-shipped" | "customized" | null;
  readonly derivedFrom: {
    readonly label: string;
    readonly open: (() => void) | null;
  } | null;
};

/** One in-use copy over the list. */
export function SkillDialog(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  /** The version a chat's card asked for: the dialog opens on History with it chosen. */
  readonly historyAt: string | null;
  readonly storeStatus: SkillListsStatus;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  readonly onReview: (change: WaitingChange) => void;
  /** What opens a copy's source, or null where the source cannot be opened from here. */
  readonly openSource: (source: SkillDerivation) => (() => void) | null;
}): ReactNode {
  const { skill } = props;
  const changeable = changeableSkill(skill);
  const canChange = skill.builtIn === null || props.storeStatus === "ready";
  const version = useSkillVersionQuery(
    props.environmentId,
    skill.skillId,
    skill.inUse.version,
  );
  // History's own read: a copy's source is History's first entry, and the
  // header names it too.
  const history = useSkillHistoryQuery(props.environmentId, skill.skillId);
  const target = changeable ?? {
    skillId: skill.skillId,
    name: skill.inUse.name,
    base: skill.shared ?? skill.inUse.version,
  };
  const freeze = useSkillFreeze(props.environmentId, skill);
  const remove = useSkillRemove(
    props.environmentId,
    target,
    skill.builtIn === null
      ? null
      : (outcome) => {
          if (outcome === "live") props.onRemoved();
          else props.onClose();
        },
  );
  // Traycer's text follows the app again once reset, which opens from the
  // Built-in list rather than as this copy.
  const reset = useSkillReset(props.environmentId, target, props.onClose);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const traycersVersion = resetVersion(skill, changeable);
  return (
    <SkillDialogView
      name={skill.inUse.name}
      description={skill.inUse.description}
      marks={copyMarks(
        skill,
        history.data?.derivedFrom ?? null,
        props.openSource,
      )}
      appliesTo={
        <CopyAppliesTo
          pageEnvironmentId={props.environmentId}
          skill={skill}
          storeStatus={props.storeStatus}
        />
      }
      reviewer={skill.reviewer}
      frozen={skill.frozen}
      waiting={skill.waiting.at(0)}
      pending={writing}
      freezePending={freeze.isPending}
      canAct={skill.builtIn === null || props.storeStatus !== "failed"}
      canChange={canChange}
      canRemove={changeable !== null && !removeOnlyDropsChange(skill)}
      removalBase={target.base}
      removeDescription={removeDescription(skill)}
      files={
        <SkillFilesTab
          environmentId={props.environmentId}
          skillId={skill.skillId}
          version={version}
        />
      }
      history={
        <SkillHistoryTab
          environmentId={props.environmentId}
          skill={skill}
          canRestore={canChange}
          openedAt={props.historyAt}
          onClose={props.onClose}
          onRestoredChange={null}
        />
      }
      opensOnHistory={props.historyAt !== null}
      onClose={props.onClose}
      onReview={props.onReview}
      onFreeze={(frozen) => freeze.mutate(frozen)}
      onRemove={(base, done) => {
        if (base === null) return;
        remove.mutate(base, {
          onSuccess: (result) => done(result.kind === "written"),
        });
      }}
      onReset={
        traycersVersion === null ? null : () => reset.mutate(traycersVersion)
      }
    />
  );
}

/**
 * Whether removing a built-in its owner changed would only drop the change:
 * a change for some tasks and bots only overrides Traycer's text for those
 * agents alone, so the store answers Remove by putting Traycer's text back
 * as shipped, which is what Reset does, and Remove is not offered.
 */
function removeOnlyDropsChange(skill: SkillWithCopy): boolean {
  return (
    skill.builtIn !== null &&
    skill.inUse.places.every(
      (place) => place.kind === "factory" || place.kind === "bot",
    )
  );
}

/** Traycer's version a customized built-in resets to, offered to its reviewer while it can be changed; null elsewhere. */
function resetVersion(
  skill: SkillWithCopy,
  changeable: ChangeableSkill | null,
): string | null {
  return changeable !== null && skill.reviewer
    ? (skill.builtIn?.settled ?? null)
    : null;
}

/**
 * "Applies to" of a skill with a copy in use, offered as Remove is. It is set
 * from the skill's own environment: a team's skill listed in Personal is
 * still the team's.
 */
function CopyAppliesTo(props: {
  readonly pageEnvironmentId: string;
  readonly skill: SkillWithCopy;
  readonly storeStatus: SkillListsStatus;
}): ReactNode {
  const { skill } = props;
  const environment = {
    environmentId: skill.owner.environmentId ?? props.pageEnvironmentId,
    name: ownerEnvironmentName(skill.owner),
    personal: skill.owner.kind === "user",
  };
  const apply = useSkillAppliesTo(environment, {
    skillId: skill.skillId,
    name: skill.inUse.name,
  });
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const base = changeableSkill(skill)?.base ?? null;
  // A built-in's copy waits for the list's read, as its other controls do.
  const ready = skill.builtIn === null || props.storeStatus === "ready";
  return (
    <SkillHeaderAppliesTo
      name={skill.inUse.name}
      environment={environment}
      places={skill.inUse.places}
      base={base}
      // A built-in's copy listed with a version in use is one its owner
      // changed; one that follows the app is listed as the built-in.
      othersKeepTraycers={skill.builtIn !== null}
      disabled={base === null || writing || !ready}
      waiting={base !== null && skill.waiting.length > 0}
      pending={apply.isPending}
      onApply={(appliesTo, { base, places }) => {
        if (base !== null) apply.mutate({ appliesTo, base, places });
      }}
    />
  );
}

/** An in-use copy is a built-in's only as this environment customized it. */
function copyMarks(
  skill: SkillWithCopy,
  source: SkillDerivation | null,
  openSource: (source: SkillDerivation) => (() => void) | null,
): SkillMarks {
  const label = source === null ? null : derivedFromLine(source);
  return {
    builtIn: skill.builtIn === null ? null : "customized",
    derivedFrom:
      source === null || label === null
        ? null
        : { label, open: openSource(source) },
  };
}

/** Presentation and controls shared by in-use and as-shipped copies. */
type SkillDialogViewProps = {
  readonly name: string;
  /** Null for a version saved before descriptions were kept; may hold line breaks. */
  readonly description: string | null;
  readonly marks: SkillMarks;
  /** "Applies to", beside the name. */
  readonly appliesTo: ReactNode;
  readonly reviewer: boolean;
  readonly frozen: boolean;
  readonly waiting: WaitingChange | undefined;
  readonly pending: boolean;
  readonly freezePending: boolean;
  readonly canAct: boolean;
  readonly canChange: boolean;
  /** Remove applies to the skill; while a change waits it is drawn off and says so. */
  readonly canRemove: boolean;
  readonly removalBase: string | null;
  readonly removeDescription: string;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  /** History is shown first rather than the Skill tab, where there is one. */
  readonly opensOnHistory: boolean;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
  readonly onFreeze: (frozen: boolean) => void;
  readonly onRemove: (
    base: string | null,
    done: (written: boolean) => void,
  ) => void;
  /** Offered on a customized built-in to its reviewer; null elsewhere. */
  readonly onReset: (() => void) | null;
};

export function SkillDialogView(props: SkillDialogViewProps): ReactNode {
  // The base the person saw when they chose Remove, which the removal quotes.
  const [removal, setRemoval] = useState<{
    readonly base: string | null;
  } | null>(null);
  const showRemoval =
    removal !== null &&
    props.canAct &&
    props.canRemove &&
    props.waiting === undefined;
  if (removal !== null && !showRemoval) setRemoval(null);
  const [resetting, setResetting] = useState(false);
  const showReset = resetting && props.canAct && props.onReset !== null;
  if (resetting && !showReset) setResetting(false);
  const remove = (base: string | null): void =>
    props.onRemove(base, (written) => {
      setRemoval(null);
      if (written) props.onClose();
    });
  return (
    <SkillDialogFrame
      name={props.name}
      description={props.description}
      marks={props.marks}
      appliesTo={props.appliesTo}
      controls={
        <>
          <SkillLock
            reviewer={props.reviewer}
            frozen={props.frozen}
            disabled={props.pending || !props.canAct}
            pending={props.freezePending}
            onFreeze={props.onFreeze}
          />
          <SkillDialogMenu
            canRemove={props.canRemove}
            waiting={props.waiting !== undefined}
            disabled={props.pending || !props.canAct || !props.canChange}
            onReset={props.onReset === null ? null : () => setResetting(true)}
            onRemove={() => setRemoval({ base: props.removalBase })}
          />
        </>
      }
      line={
        <SkillWaitingLine
          waiting={props.waiting}
          reviewer={props.reviewer}
          onReview={props.onReview}
        />
      }
      files={props.files}
      history={props.history}
      opensOnHistory={props.opensOnHistory}
      onClose={props.onClose}
      layer={
        <>
          <ConfirmDestructiveDialog
            open={showRemoval}
            onOpenChange={(open) => {
              if (!open) setRemoval(null);
            }}
            title={removeTitle(props.name)}
            description={props.removeDescription}
            cascadeSummary={null}
            actionLabel="Remove"
            isPending={props.pending}
            blockedReason={props.canChange ? null : ""}
            onConfirm={() => {
              if (props.canChange && removal !== null) remove(removal.base);
            }}
          />
          <ConfirmDestructiveDialog
            open={showReset}
            onOpenChange={(open) => {
              if (!open) setResetting(false);
            }}
            title={resetTitle(props.name)}
            description={RESET_DESCRIPTION}
            cascadeSummary={null}
            actionLabel="Reset"
            isPending={props.pending}
            blockedReason={props.canChange ? null : ""}
            onConfirm={() => {
              if (props.canChange) props.onReset?.();
            }}
          />
        </>
      }
    />
  );
}

/**
 * A skill under Deleted, opened from a chat's card on its History: who
 * removed it, and Restore where the person may bring it back. Nothing else
 * acts on a removed skill, so it has no lock and no ⋯ menu. Its files are the
 * removal's, which keeps the files it removed.
 */
export function RemovedSkillDialog(props: {
  readonly environmentId: string;
  readonly row: DeletedRow;
  /** Whose the skill is: the environment it was removed from. */
  readonly owner: SkillOwner;
  readonly historyAt: string;
  readonly onClose: () => void;
}): ReactNode {
  const { skill, restore } = props.row;
  const removal = skill.deleted.version;
  const version = useSkillVersionQuery(
    props.environmentId,
    skill.skillId,
    removal,
  );
  return (
    <SkillDialogFrame
      name={skill.name}
      description={null}
      marks={{
        builtIn: skill.builtIn ? "as-shipped" : null,
        derivedFrom: null,
      }}
      appliesTo={null}
      controls={null}
      line={
        <SkillDialogStrip
          action={
            restore === null ? null : (
              <RestoreButton
                environmentId={props.environmentId}
                skill={skill}
                version={restore}
              />
            )
          }
        >
          <RemovedLine by={skill.deleted.by} at={skill.deleted.at} />
        </SkillDialogStrip>
      }
      files={
        <SkillFilesTab
          environmentId={props.environmentId}
          skillId={skill.skillId}
          version={version}
        />
      }
      history={
        <SkillHistory
          environmentId={props.environmentId}
          skillId={skill.skillId}
          owner={props.owner}
          inUseVersion={removal}
          markerVersion={null}
          openedAt={props.historyAt}
          restore={null}
        />
      }
      opensOnHistory
      onClose={props.onClose}
      layer={null}
    />
  );
}

function RemovedLine(props: {
  readonly by: Author;
  readonly at: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  return removedLine(authorName(props.by), age);
}

/**
 * An opened skill: its name and marks with `controls` beside them, its
 * description, a `line` under it, and its Skill and History tabs, showing
 * History first when `opensOnHistory`. `layer`: a dialog raised over it,
 * such as Remove's question.
 */
function SkillDialogFrame(props: {
  readonly name: string;
  /** Null for a version saved before descriptions were kept; may hold line breaks. */
  readonly description: string | null;
  readonly marks: SkillMarks;
  /** "Applies to", beside the name; null where it cannot be changed. */
  readonly appliesTo: ReactNode;
  readonly controls: ReactNode;
  readonly line: ReactNode;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly opensOnHistory: boolean;
  readonly onClose: () => void;
  readonly layer: ReactNode;
}): ReactNode {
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
        className="flex h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,52rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,52rem,var(--safe-area-width))]"
        onOpenAutoFocus={focusPanelRatherThanAppliesTo}
      >
        <div className="flex min-w-0 shrink-0 flex-col gap-1 py-3 ps-4 pe-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2">
            <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-x-2.5 gap-y-1 sm:basis-0">
              <DialogTitle className="max-w-full min-w-0 truncate">
                {props.name}
              </DialogTitle>
              {props.appliesTo}
              <SkillMarksView marks={props.marks} />
            </div>
            <div className="ms-auto flex shrink-0 items-center gap-1.5">
              {props.controls}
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
          </div>
          {props.description === null ? null : (
            <p className="max-h-[25dvh] overflow-y-auto whitespace-pre-line wrap-anywhere text-muted-foreground">
              {props.description}
            </p>
          )}
        </div>
        {props.line}
        <SkillDialogTabs
          files={props.files}
          history={props.history}
          opensOnHistory={props.opensOnHistory}
        />
      </DialogContent>
      {props.layer}
    </Dialog>
  );
}

function SkillMarksView(props: { readonly marks: SkillMarks }): ReactNode {
  const { builtIn, derivedFrom } = props.marks;
  return (
    <>
      {builtIn === null ? null : <SkillMark {...BUILT_IN_MARK} />}
      {builtIn === "customized" ? <SkillMark {...CUSTOMIZED_MARK} /> : null}
      {derivedFrom === null ? null : (
        <TooltipWrapper
          label={DERIVED_FROM_TOOLTIP}
          side="bottom"
          sideOffset={undefined}
          align="center"
        >
          {derivedFrom.open === null ? (
            <Badge variant="muted" wrap tabIndex={0}>
              {derivedFrom.label}
            </Badge>
          ) : (
            <Badge
              variant="muted"
              wrap
              asChild
              className="hover:bg-foreground/8 hover:text-foreground"
            >
              <button type="button" onClick={derivedFrom.open}>
                {derivedFrom.label}
              </button>
            </Badge>
          )}
        </TooltipWrapper>
      )}
    </>
  );
}

function SkillMark(props: {
  readonly label: string;
  readonly tooltip: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="bottom"
      sideOffset={undefined}
      align="center"
    >
      {/* A tab stop, so the tooltip shows on keyboard focus too. */}
      <Badge variant="muted" tabIndex={0}>
        {props.label}
      </Badge>
    </TooltipWrapper>
  );
}

/**
 * Whether agents' changes apply at once or wait for approval. A member sees
 * it as it stands and cannot change it.
 */
function SkillLock(props: {
  readonly reviewer: boolean;
  readonly frozen: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onFreeze: (frozen: boolean) => void;
}): ReactNode {
  return (
    <span className="flex items-center gap-1.5">
      <SettingsSegmentedControl
        value={props.frozen ? "frozen" : "self-evolving"}
        options={[
          { value: "self-evolving", label: SELF_EVOLVING },
          { value: "frozen", label: FROZEN },
        ]}
        onChange={(next) => props.onFreeze(next === "frozen")}
        ariaLabel="Agents' changes"
        disabled={!props.reviewer || props.disabled}
      />
      {props.pending ? <MutedAgentSpinner /> : null}
      <InfoTip
        label={props.reviewer ? LOCK_TOOLTIP_ADMIN : LOCK_TOOLTIP_MEMBER}
        mark="info"
        side="bottom"
      />
    </span>
  );
}

/** An item of the ⋯ menu that a waiting change turns off. */
type SkillMenuItemId = "reset" | "remove";

/** Whether an item's tooltip is open, as the menu holds it. */
interface SkillMenuItemTooltip {
  readonly tooltipOpen: boolean;
  readonly onTooltipOpenChange: (open: boolean) => void;
}

interface SkillDialogMenuProps {
  readonly canRemove: boolean;
  readonly waiting: boolean;
  readonly disabled: boolean;
  readonly onReset: (() => void) | null;
  readonly onRemove: () => void;
}

/** The ⋯ menu: Reset and Remove. */
function SkillDialogMenu(props: SkillDialogMenuProps): ReactNode {
  if (!props.canRemove && props.onReset === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="muted" size="icon-sm" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <SkillDialogMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The ⋯ menu's items. While a change waits, each stays in it, drawn off and
 * saying why (`SkillMenuItem`). They hold which one's tooltip is open, so
 * opening one, by pointer or by keyboard, closes the other: a tooltip opened
 * from outside Radix never tells its siblings to close, as one Radix opens
 * does. That state lives inside the menu's content so it goes with it
 * whenever the menu closes or its pane hides it: Radix does not report a
 * controlled tooltip closed as it unmounts, so state kept above the content
 * would reopen the menu with a tooltip nothing pointed at.
 */
function SkillDialogMenuItems(props: SkillDialogMenuProps): ReactNode {
  const [openTooltip, setOpenTooltip] = useState<SkillMenuItemId | null>(null);
  // A tooltip that went with the wait is not left open for the next one.
  if (!props.waiting && openTooltip !== null) setOpenTooltip(null);
  const tooltipOf = (id: SkillMenuItemId): SkillMenuItemTooltip => ({
    tooltipOpen: openTooltip === id,
    onTooltipOpenChange: (open: boolean) =>
      setOpenTooltip((current) => {
        if (open) return id;
        return current === id ? null : current;
      }),
  });
  return (
    <>
      {props.onReset === null ? null : (
        <SkillMenuItem
          variant="default"
          waiting={props.waiting}
          disabled={props.disabled}
          {...tooltipOf("reset")}
          onSelect={props.onReset}
        >
          {RESET_TO_TRAYCERS}
        </SkillMenuItem>
      )}
      {props.canRemove ? (
        <SkillMenuItem
          variant="destructive"
          waiting={props.waiting}
          disabled={props.disabled}
          {...tooltipOf("remove")}
          onSelect={props.onRemove}
        >
          Remove
        </SkillMenuItem>
      ) : null}
    </>
  );
}

/**
 * An item of the ⋯ menu. While a change waits it is drawn off and says why
 * (`unavailableAria`), choosing it keeps the menu open and does nothing, and
 * the pointer neither lights it nor focuses it; the arrow keys still reach
 * it, lit, with its tooltip. Otherwise `disabled` turns it off without a
 * word.
 */
function SkillMenuItem(
  props: SkillMenuItemTooltip & {
    readonly variant: "default" | "destructive";
    readonly waiting: boolean;
    readonly disabled: boolean;
    readonly onSelect: () => void;
    readonly children: ReactNode;
  },
): ReactNode {
  const reason = props.waiting ? UNAVAILABLE_WHILE_WAITING : null;
  const pointerOpened = useRef(false);
  // A wait that starts again under a still pointer opens the tooltip anew.
  useEffect(() => {
    if (!props.waiting) pointerOpened.current = false;
  }, [props.waiting]);
  return (
    <TooltipWrapper
      label={reason}
      side="left"
      sideOffset={undefined}
      align="center"
      open={props.tooltipOpen}
      onOpenChange={props.onTooltipOpenChange}
    >
      <DropdownMenuItem
        variant={props.variant}
        disabled={!props.waiting && props.disabled}
        {...unavailableAria(reason)}
        onPointerMove={(event) => {
          // Radix's menu item and tooltip answer only a mouse's moves; a
          // tap's drift would open a tooltip nothing then closes.
          if (!props.waiting || event.pointerType !== "mouse") return;
          // Radix focuses, so lights, an item the pointer moves over unless
          // this is prevented, which stops the tooltip opening itself too.
          event.preventDefault();
          // So it opens here, once per entry as Radix's own would, so a
          // click that closed it does not bring it back on the next move.
          if (pointerOpened.current) return;
          pointerOpened.current = true;
          props.onTooltipOpenChange(true);
        }}
        onPointerLeave={(event) => {
          pointerOpened.current = false;
          // It never took the focus, so it closes as the pointer leaves
          // rather than once the pointer clears Radix's grace area.
          if (props.waiting && event.currentTarget !== document.activeElement)
            props.onTooltipOpenChange(false);
        }}
        onMouseDown={(event) => {
          // A click would focus it, so light it, as a pointer move would.
          if (props.waiting) event.preventDefault();
        }}
        onSelect={(event) => {
          if (props.waiting) event.preventDefault();
          else props.onSelect();
        }}
      >
        {props.children}
      </DropdownMenuItem>
    </TooltipWrapper>
  );
}

/** The change waiting on the skill, as one line under its description. */
function SkillWaitingLine(props: {
  readonly waiting: WaitingChange | undefined;
  readonly reviewer: boolean;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { waiting } = props;
  return waiting === undefined ? null : (
    <SkillDialogStrip
      action={
        <Button type="button" size="sm" onClick={() => props.onReview(waiting)}>
          {props.reviewer ? "Review" : "View"}
        </Button>
      }
    >
      {waiting.by.traycer
        ? "Traycer has an update."
        : waitingLine(authorName(waiting.by), waiting.gone)}
    </SkillDialogStrip>
  );
}

/** A line under the description, and what the person can do about it. */
function SkillDialogStrip(props: {
  readonly children: ReactNode;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 py-1.5 ps-4 pe-3">
      <p className="min-w-0 flex-1 wrap-anywhere">{props.children}</p>
      {props.action}
    </div>
  );
}

function SkillDialogTabs(props: {
  readonly files: ReactNode;
  readonly history: ReactNode | null;
  readonly opensOnHistory: boolean;
}): ReactNode {
  const opensOn =
    props.opensOnHistory && props.history !== null ? "history" : "skill";
  return (
    <Tabs defaultValue={opensOn} className="min-h-0 flex-1 gap-0">
      <div className="shrink-0 px-4 pt-2">
        <TabsList variant="line" className="w-full justify-start">
          <TabsTrigger value="skill" className="flex-none">
            Skill
          </TabsTrigger>
          {props.history === null ? null : (
            <TabsTrigger value="history" className="flex-none">
              History
            </TabsTrigger>
          )}
        </TabsList>
      </div>
      <TabsContent value="skill" className="flex min-h-0 flex-col">
        {props.files}
      </TabsContent>
      {props.history === null ? null : (
        <TabsContent value="history" className="flex min-h-0 flex-col">
          {props.history}
        </TabsContent>
      )}
    </Tabs>
  );
}
