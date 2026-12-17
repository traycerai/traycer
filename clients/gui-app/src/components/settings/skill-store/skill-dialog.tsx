import { useState, type ReactNode } from "react";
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
  SkillDerivation,
  SkillWithCopy,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  RESET_TO_TRAYCERS,
  authorName,
  ownerEnvironmentName,
} from "@/lib/skill-store/skill-store-words";
import { InfoTip } from "./info-tip";
import {
  BUILT_IN_MARK,
  CUSTOMIZED_MARK,
  DERIVED_FROM_TOOLTIP,
  FROZEN,
  LOCK_TOOLTIP_ADMIN,
  LOCK_TOOLTIP_MEMBER,
  SELF_EVOLVING,
  derivedFromLine,
  removeDescription,
  removeTitle,
  waitingLine,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { SkillHistoryTab } from "./skill-history-tab";
import { SkillHeaderAppliesTo } from "./skill-header-applies-to";
import type { SkillListsStatus } from "./skill-list-model";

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
      canRemove={changeable !== null}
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
          onClose={props.onClose}
        />
      }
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
      disabled={base === null || writing || !ready}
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
  readonly canRemove: boolean;
  readonly removalBase: string | null;
  readonly removeDescription: string;
  readonly files: ReactNode;
  readonly history: ReactNode | null;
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
  const showRemoval = removal !== null && props.canAct && props.canRemove;
  if (removal !== null && !showRemoval) setRemoval(null);
  const remove = (base: string | null): void =>
    props.onRemove(base, (written) => {
      setRemoval(null);
      if (written) props.onClose();
    });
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
              <SkillLock
                reviewer={props.reviewer}
                frozen={props.frozen}
                disabled={props.pending || !props.canAct}
                pending={props.freezePending}
                onFreeze={props.onFreeze}
              />
              <SkillDialogMenu
                canRemove={props.canRemove}
                disabled={props.pending || !props.canAct || !props.canChange}
                onReset={props.onReset}
                onRemove={() => setRemoval({ base: props.removalBase })}
              />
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
        <SkillWaitingLine
          waiting={props.waiting}
          reviewer={props.reviewer}
          onReview={props.onReview}
        />
        <SkillDialogTabs files={props.files} history={props.history} />
      </DialogContent>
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

function SkillDialogMenu(props: {
  readonly canRemove: boolean;
  readonly disabled: boolean;
  readonly onReset: (() => void) | null;
  readonly onRemove: () => void;
}): ReactNode {
  return props.canRemove ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="muted" size="icon-sm" aria-label="More">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.onReset === null ? null : (
          <DropdownMenuItem disabled={props.disabled} onSelect={props.onReset}>
            {RESET_TO_TRAYCERS}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          variant="destructive"
          disabled={props.disabled}
          onSelect={props.onRemove}
        >
          Remove
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
}

/** The change waiting on the skill, as one line under its description. */
function SkillWaitingLine(props: {
  readonly waiting: WaitingChange | undefined;
  readonly reviewer: boolean;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { waiting } = props;
  return waiting === undefined ? null : (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 bg-foreground/3 py-1.5 ps-4 pe-3">
      <p className="min-w-0 flex-1 wrap-anywhere">
        {waiting.by.traycer
          ? "Traycer has an update."
          : waitingLine(authorName(waiting.by), waiting.gone)}
      </p>
      <Button type="button" size="sm" onClick={() => props.onReview(waiting)}>
        {props.reviewer ? "Review" : "View"}
      </Button>
    </div>
  );
}

function SkillDialogTabs(props: {
  readonly files: ReactNode;
  readonly history: ReactNode | null;
}): ReactNode {
  return (
    <Tabs defaultValue="skill" className="min-h-0 flex-1 gap-0">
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
