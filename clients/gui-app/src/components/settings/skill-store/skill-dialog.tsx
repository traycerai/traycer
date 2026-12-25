import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ExternalLink, MoreHorizontal, XIcon } from "lucide-react";
import {
  useSkillHistoryQuery,
  useSkillRepositoriesQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useKnownTeamViewer } from "@/hooks/environment/use-known-team-viewer";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
  updateToTake,
  useSkillAppliesTo,
  useSkillRemove,
  useSkillSetMode,
  useSkillTakeUpdate,
  useSkillWriteOnItsWay,
} from "@/hooks/skill-store/use-skill-store-writes";
import { useOpenLink } from "@/lib/links/open-link";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  skillIsCustomized,
  skillIsFollowed,
  skillSettingOf,
  skillSourceOf,
  type Author,
  type SkillDerivation,
  type SkillMode,
  type SkillOwner,
  type SkillPullRequest,
  type SkillSetting,
  type SkillSource,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  ownerEnvironmentName,
  skillModeLabel,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { RestoreSkill } from "./deleted-skills-tab";
import {
  DERIVED_FROM_TOOLTIP,
  LOCK_TOOLTIP_MEMBER,
  UNAVAILABLE_WHILE_WAITING,
  customizedMark,
  derivedFromLine,
  followedSkillOptions,
  pullRequestLine,
  removalQuestion,
  removedLine,
  skillModeOptions,
  sourceMark,
  takeAgainDescription,
  takeAgainTitle,
  waitingLine,
  whileInUse,
  whileWaiting,
  type RemovalQuestion,
  type SkillMark,
  type SkillSettingOption,
} from "./skill-dialog-words";
import { SkillFilesTab } from "./skill-files-tab";
import { SkillHistory, SkillHistoryTab } from "./skill-history-tab";
import { SkillHeaderAppliesTo } from "./skill-header-applies-to";
import { ownedHere, type DeletedRow } from "./skill-list-model";
import { SkillModeSelect } from "./skill-mode-select";
import { SkillValueMark } from "./skill-value-mark";
import { unavailableAria } from "./unavailable-aria";
import { useViewerLock } from "./viewer-lock";

function focusPanelRatherThanAppliesTo(event: Event): void {
  declineListSearchAutoFocus(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
}

/**
 * The marks beside an opened skill's name. `team`: in Personal, the team whose
 * skill it is, as the list's "Source" says it. `chips`: that it is Traycer's, or
 * the repository it was imported from and whether it was edited here since.
 * `derivedFrom`: the skill a copy started from, with what opens it, null
 * where it cannot be opened from here.
 */
type SkillMarks = {
  readonly team: string | null;
  readonly chips: readonly SkillMark[];
  readonly derivedFrom: {
    readonly label: string;
    readonly open: (() => void) | null;
  } | null;
};

/** One in-use copy over the list. */
export function SkillDialog(props: {
  /** The page's environment: in Personal a team's skill says whose it is. */
  readonly environment: SkillsPickEnvironment;
  readonly skill: SkillWithCopy;
  /** The version a chat's card asked for: the dialog opens on History with it chosen. */
  readonly historyAt: string | null;
  readonly onClose: () => void;
  readonly onReview: (change: WaitingChange) => void;
  /** What opens a copy's source, or null where the source cannot be opened from here. */
  readonly openSource: (source: SkillDerivation) => (() => void) | null;
}): ReactNode {
  const { skill, environment } = props;
  const { environmentId } = environment;
  const team = ownedHere(environment, skill.owner) ? null : skill.owner;
  const changeable = changeableSkill(skill);
  const version = useSkillVersionQuery(
    environmentId,
    skill.skillId,
    skill.inUse.version,
  );
  // History's own read: a copy's source is History's first entry, and the
  // header names it too.
  const history = useSkillHistoryQuery(environmentId, skill.skillId);
  const target = changeable ?? {
    skillId: skill.skillId,
    name: skill.inUse.name,
    base: skill.shared ?? skill.inUse.version,
  };
  const setMode = useSkillSetMode(environmentId, skill);
  const options = useSkillSettingOptions(environmentId, skill, props.onReview);
  const remove = useSkillRemove(environmentId, target);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const locked = useViewerLock();
  // Also in Personal, where nothing is locked on a team's skill.
  const viewer = useKnownTeamViewer(skill.owner.environmentId);
  return (
    <SkillDialogView
      name={skill.inUse.name}
      marks={copyMarks(
        skill,
        team === null ? null : (team.name ?? "A team"),
        history.data?.derivedFrom ?? null,
        props.openSource,
      )}
      appliesTo={
        <CopyAppliesTo pageEnvironmentId={environmentId} skill={skill} />
      }
      reviewer={skill.reviewer}
      personal={skill.owner.kind === "user"}
      setting={skillSettingOf(skill)}
      options={options}
      editedFrom={
        skill.reviewer && skillIsCustomized(skill) ? skillSourceOf(skill) : null
      }
      removeUnavailable={locked ?? whileChangeWaits(skill)}
      pending={writing}
      settingPending={setMode.isPending}
      canRemove={changeable !== null && !skillIsFollowed(skill)}
      removalBase={target.base}
      removalQuestion={removalQuestion(
        skill,
        team === null ? null : ownerEnvironmentName(team),
        viewer,
      )}
      lines={
        <SkillOpenChanges
          environmentId={environmentId}
          skill={skill}
          onReview={props.onReview}
        />
      }
      files={
        <SkillFilesTab
          environmentId={environmentId}
          skillId={skill.skillId}
          version={version}
        />
      }
      history={
        <SkillHistoryTab
          environmentId={environmentId}
          skill={skill}
          openedAt={props.historyAt}
        />
      }
      opensOnHistory={props.historyAt !== null}
      onClose={props.onClose}
      onSet={(setting, onSettled) => {
        setMode.mutate(setting, { onSettled });
      }}
      onRemove={(base, done) => {
        remove.mutate(base, {
          onSuccess: (result) => done(result.kind === "written"),
        });
      }}
    />
  );
}

/**
 * What the skill's dropdown offers. Whether Traycer may raise pull requests in
 * a followed skill's repository is asked of the skill's own environment, which
 * follows it, and only for the reviewer, who alone can choose.
 */
function useSkillSettingOptions(
  pageEnvironmentId: string,
  skill: SkillWithCopy,
  onReview: (change: WaitingChange) => void,
): readonly SkillSettingOption<SkillSetting>[] {
  const source = skillSourceOf(skill);
  const followed = skillIsFollowed(skill) ? source : null;
  const repositories = useSkillRepositoriesQuery(
    followed !== null && skill.reviewer
      ? (skill.owner.environmentId ?? pageEnvironmentId)
      : null,
  );
  if (followed === null) {
    const options = skillModeOptions(source, skill.owner.kind === "user");
    return skill.mode === "self_evolving"
      ? whileInUse(options, skill.waiting, skill.owner)
      : whileWaiting(options, skill.waiting, onReview);
  }
  const mayPropose =
    repositories.data?.some(
      (repository) =>
        repository.mayPropose &&
        repository.skills.some(({ skillId }) => skillId === skill.skillId),
    ) ?? false;
  return followedSkillOptions(followed, mayPropose || skill.agentsPropose);
}

/**
 * "Applies to" of a skill with a copy in use, offered as Remove is; on a
 * followed skill, only to its reviewer. It is set from the skill's own
 * environment: a team's skill listed in Personal is still the team's.
 */
function CopyAppliesTo(props: {
  readonly pageEnvironmentId: string;
  readonly skill: SkillWithCopy;
}): ReactNode {
  const { skill } = props;
  const environment = {
    environmentId: skill.owner.environmentId ?? props.pageEnvironmentId,
    name: ownerEnvironmentName(skill.owner),
    personal: skill.owner.kind === "user",
  };
  const apply = useSkillAppliesTo(props.pageEnvironmentId, environment, {
    skillId: skill.skillId,
    name: skill.inUse.name,
  });
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const locked = useViewerLock();
  const base = changeableSkill(skill)?.base ?? null;
  return (
    <SkillHeaderAppliesTo
      name={skill.inUse.name}
      environment={environment}
      places={skill.inUse.places}
      base={base}
      disabled={base === null || writing}
      unavailable={base === null ? null : appliesToUnavailable(skill, locked)}
      pending={apply.isPending}
      onApply={(appliesTo, { base, places }) => {
        if (base !== null) apply.mutate({ appliesTo, base, places });
      }}
    />
  );
}

function appliesToUnavailable(
  skill: SkillWithCopy,
  locked: string | null,
): string | null {
  if (skillIsFollowed(skill) && !skill.reviewer) return LOCK_TOOLTIP_MEMBER;
  return locked ?? whileChangeWaits(skill);
}

function whileChangeWaits(skill: SkillWithCopy): string | null {
  return skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
}

/** Marks beside an opened skill's name: source chip, Customized (when edited), and derivation link. */
function copyMarks(
  skill: SkillWithCopy,
  team: string | null,
  source: SkillDerivation | null,
  openSource: (source: SkillDerivation) => (() => void) | null,
): SkillMarks {
  const label = source === null ? null : derivedFromLine(source);
  return {
    team,
    chips: importedMarks(skill.source, skill.mode),
    derivedFrom:
      source === null || label === null
        ? null
        : { label, open: openSource(source) },
  };
}

function importedMarks(
  source: SkillWithCopy["source"],
  mode: SkillMode,
): readonly SkillMark[] {
  if (source === null) return [];
  return source.customized
    ? [sourceMark(source), customizedMark(source, mode)]
    : [sourceMark(source)];
}

type SkillDialogViewProps = {
  readonly name: string;
  readonly marks: SkillMarks;
  /** "Applies to", beside the name. */
  readonly appliesTo: ReactNode;
  readonly reviewer: boolean;
  readonly personal: boolean;
  readonly setting: SkillSetting;
  readonly options: readonly SkillSettingOption<SkillSetting>[];
  /** The repository whose version Auto-update puts in place of edits made here; null where there are none, or the person may not set it. */
  readonly editedFrom: SkillSource | null;
  readonly pending: boolean;
  readonly settingPending: boolean;
  /** Remove applies to the skill. */
  readonly canRemove: boolean;
  /** Why Remove is drawn off, which it then says; null while it is offered. */
  readonly removeUnavailable: string | null;
  readonly removalBase: string;
  readonly removalQuestion: RemovalQuestion;
  readonly lines: ReactNode;
  readonly files: ReactNode;
  readonly history: ReactNode;
  /** History is shown first rather than the Skill tab. */
  readonly opensOnHistory: boolean;
  readonly onClose: () => void;
  readonly onSet: (setting: SkillSetting, onSettled: () => void) => void;
  readonly onRemove: (base: string, done: (written: boolean) => void) => void;
};

function SkillDialogLayer(props: {
  readonly name: string;
  readonly personal: boolean;
  readonly pending: boolean;
  readonly settingPending: boolean;
  readonly removalQuestion: RemovalQuestion;
  readonly removal: { readonly base: string } | null;
  readonly showRemoval: boolean;
  readonly takeAgainFrom: SkillSource | null;
  readonly settingSelect: RefObject<HTMLButtonElement | null>;
  readonly onCancelRemoval: () => void;
  readonly onConfirmRemoval: (base: string) => void;
  readonly onCancelTakeAgain: () => void;
  readonly onConfirmTakeAgain: () => void;
}): ReactNode {
  return (
    <>
      <ConfirmDestructiveDialog
        open={props.showRemoval}
        onOpenChange={(open) => {
          if (!open) props.onCancelRemoval();
        }}
        title={props.removalQuestion.title}
        description={props.removalQuestion.description}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={props.pending}
        blockedReason={null}
        onConfirm={() => {
          if (props.removal !== null)
            props.onConfirmRemoval(props.removal.base);
        }}
      />
      {props.takeAgainFrom !== null ? (
        <TakeAgainDialog
          source={props.takeAgainFrom}
          personal={props.personal}
          disabled={props.pending}
          pending={props.settingPending}
          settingSelect={props.settingSelect}
          onCancel={props.onCancelTakeAgain}
          onConfirm={props.onConfirmTakeAgain}
        />
      ) : null}
    </>
  );
}

function SkillDialogView(props: SkillDialogViewProps): ReactNode {
  // The base the person saw when they chose Remove, which the removal quotes.
  const [removal, setRemoval] = useState<{ readonly base: string } | null>(
    null,
  );
  const canRemoveNow = props.canRemove && props.removeUnavailable === null;
  const showRemoval = removal !== null && canRemoveNow;
  if (removal !== null && !showRemoval) setRemoval(null);
  const [askTakeAgain, setAskTakeAgain] = useState(false);
  const settingSelect = useRef<HTMLButtonElement>(null);
  if (askTakeAgain && props.editedFrom === null) setAskTakeAgain(false);
  const remove = (base: string): void =>
    props.onRemove(base, (written) => {
      setRemoval(null);
      if (written) props.onClose();
    });
  const choose = (next: SkillSetting): void => {
    if (next === "auto_update" && props.editedFrom !== null)
      setAskTakeAgain(true);
    else props.onSet(next, () => {});
  };
  return (
    <SkillDialogFrame
      name={props.name}
      marks={props.marks}
      appliesTo={props.appliesTo}
      controls={
        <>
          <SkillModeSelect
            ref={settingSelect}
            value={props.setting}
            options={props.options}
            disabled={props.pending}
            memberReadOnly={!props.reviewer}
            pending={props.settingPending}
            ariaLabel="Skill setting"
            onChange={choose}
          />
          <SkillDialogMenu
            canRemove={props.canRemove}
            unavailable={props.removeUnavailable}
            disabled={props.pending}
            onRemove={() => setRemoval({ base: props.removalBase })}
          />
        </>
      }
      lines={props.lines}
      files={props.files}
      history={props.history}
      opensOnHistory={props.opensOnHistory}
      onClose={props.onClose}
      layer={
        <SkillDialogLayer
          name={props.name}
          personal={props.personal}
          pending={props.pending}
          settingPending={props.settingPending}
          removalQuestion={props.removalQuestion}
          removal={removal}
          showRemoval={showRemoval}
          takeAgainFrom={askTakeAgain ? props.editedFrom : null}
          settingSelect={settingSelect}
          onCancelRemoval={() => setRemoval(null)}
          onConfirmRemoval={remove}
          onCancelTakeAgain={() => setAskTakeAgain(false)}
          onConfirmTakeAgain={() => {
            props.onSet("auto_update", () => setAskTakeAgain(false));
          }}
        />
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
  const { skill } = props.row;
  const removal = skill.deleted.version;
  const version = useSkillVersionQuery(
    props.environmentId,
    skill.skillId,
    removal,
  );
  return (
    <SkillDialogFrame
      name={skill.name}
      marks={{ team: null, chips: [], derivedFrom: null }}
      appliesTo={null}
      controls={null}
      lines={
        <SkillDialogStrip
          action={
            <RestoreSkill environmentId={props.environmentId} row={props.row} />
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
  return removedLine(authorNameInLine(props.by), age);
}

/**
 * An opened skill: its name and marks with `controls` beside them, what is
 * open on it as `lines` under them, and its Skill and History tabs, showing
 * History first when `opensOnHistory`; one with no `history` has no tab for
 * it. `layer`: a dialog raised over it,
 * such as Remove's question.
 */
export function SkillDialogFrame(props: {
  readonly name: string;
  readonly marks: SkillMarks;
  /** "Applies to", beside the name; null where it cannot be changed. */
  readonly appliesTo: ReactNode;
  readonly controls: ReactNode;
  readonly lines: ReactNode;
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
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 py-3 ps-4 pe-3">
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
        {/* Several can be open at once, and the text under them keeps its room. */}
        <div className="max-h-[25dvh] shrink-0 overflow-y-auto">
          {props.lines}
        </div>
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
  const { team, chips, derivedFrom } = props.marks;
  return (
    <>
      {team === null ? null : (
        <Badge variant="muted" wrap>
          <SkillValueMark mark={{ kind: "team" }} />
          {team}
        </Badge>
      )}
      {chips.map((chip) => (
        <SkillMarkChip key={chip.label} {...chip} />
      ))}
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

function SkillMarkChip(props: SkillMark): ReactNode {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="bottom"
      sideOffset={undefined}
      align="center"
    >
      {/* A tab stop, so a tooltip shows on keyboard focus too. */}
      <Badge
        variant="muted"
        wrap
        tabIndex={props.tooltip === null ? undefined : 0}
      >
        {props.label}
      </Badge>
    </TooltipWrapper>
  );
}

/** Asked before Auto-update replaces the edits made here with the repository's version. */
function TakeAgainDialog(props: {
  readonly source: SkillSource;
  readonly personal: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly settingSelect: RefObject<HTMLButtonElement | null>;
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
        onCloseAutoFocus={(event) => {
          // The list whose choice asked is gone by now.
          event.preventDefault();
          props.settingSelect.current?.focus();
        }}
      >
        <div className="flex flex-col gap-1.5 p-5">
          <DialogTitle className="wrap-anywhere">
            {takeAgainTitle(props.source)}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {takeAgainDescription(props.source, props.personal)}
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
            disabled={props.disabled || props.pending}
            onClick={props.onConfirm}
          >
            {props.pending ? <MutedAgentSpinner /> : null}
            {skillModeLabel("auto_update")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Whether an item's tooltip is open, as the menu holds it. */
interface SkillMenuItemTooltip {
  readonly tooltipOpen: boolean;
  readonly onTooltipOpenChange: (open: boolean) => void;
}

interface SkillDialogMenuProps {
  readonly canRemove: boolean;
  /** Why Remove is drawn off, which it then says; null while it is offered. */
  readonly unavailable: string | null;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}

/** The ⋯ menu: Remove. */
export function SkillDialogMenu(props: SkillDialogMenuProps): ReactNode {
  if (!props.canRemove) return null;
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

/** The ⋯ menu's items. Remove stays in it while `unavailable`, off and saying why (`SkillMenuItem`). */
function SkillDialogMenuItems(props: SkillDialogMenuProps): ReactNode {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  // A tooltip that went with its reason is not left open for the next one.
  if (props.unavailable === null && tooltipOpen) setTooltipOpen(false);
  return (
    <SkillMenuItem
      variant="destructive"
      unavailable={props.unavailable}
      disabled={props.disabled}
      tooltipOpen={tooltipOpen}
      onTooltipOpenChange={setTooltipOpen}
      onSelect={props.onRemove}
    >
      Remove
    </SkillMenuItem>
  );
}

/**
 * An item of the ⋯ menu. While `unavailable` it is drawn off and says why
 * (`unavailableAria`), choosing it keeps the menu open and does nothing, and
 * the pointer neither lights it nor focuses it; the arrow keys still reach
 * it, lit, with its tooltip. Otherwise `disabled` turns it off without a
 * word.
 */
function SkillMenuItem(
  props: SkillMenuItemTooltip & {
    readonly variant: "default" | "destructive";
    readonly unavailable: string | null;
    readonly disabled: boolean;
    readonly onSelect: () => void;
    readonly children: ReactNode;
  },
): ReactNode {
  const reason = props.unavailable;
  const pointerOpened = useRef(false);
  // A reason that comes back under a still pointer opens the tooltip anew.
  useEffect(() => {
    if (reason === null) pointerOpened.current = false;
  }, [reason]);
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
        disabled={reason === null && props.disabled}
        {...unavailableAria(reason)}
        onPointerMove={(event) => {
          // Radix's menu item and tooltip answer only a mouse's moves; a
          // tap's drift would open a tooltip nothing then closes.
          if (reason === null || event.pointerType !== "mouse") return;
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
          if (reason !== null && event.currentTarget !== document.activeElement)
            props.onTooltipOpenChange(false);
        }}
        onMouseDown={(event) => {
          // A click would focus it, so light it, as a pointer move would.
          if (reason !== null) event.preventDefault();
        }}
        onSelect={(event) => {
          if (reason !== null) event.preventDefault();
          else props.onSelect();
        }}
      >
        {props.children}
      </DropdownMenuItem>
    </TooltipWrapper>
  );
}

/** What is open on the skill: the first change waiting here, then each pull request waiting in its repository. */
function SkillOpenChanges(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly onReview: (change: WaitingChange) => void;
}): ReactNode {
  const { skill } = props;
  const waiting = skill.waiting.at(0);
  const pullRequests = skillIsFollowed(skill) ? skill.pullRequests : [];
  return (
    <>
      {waiting === undefined ? null : (
        <SkillWaitingLine
          environmentId={props.environmentId}
          skill={skill}
          waiting={waiting}
          onReview={() => props.onReview(waiting)}
        />
      )}
      {pullRequests.map((pullRequest) => (
        <SkillPullRequestLine
          key={pullRequest.number}
          pullRequest={pullRequest}
        />
      ))}
    </>
  );
}

function SkillWaitingLine(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly waiting: WaitingChange;
  readonly onReview: () => void;
}): ReactNode {
  const { skill, waiting } = props;
  const publisher = sourceUpdateName(waiting);
  const update = updateToTake(skill);
  return (
    <SkillDialogStrip
      action={
        update === null ? (
          <Button type="button" size="sm" onClick={props.onReview}>
            {skill.reviewer ? "Review" : "View"}
          </Button>
        ) : (
          <TakeUpdateButton
            environmentId={props.environmentId}
            skill={skill}
            update={update}
          />
        )
      }
    >
      {publisher !== null
        ? `${publisher} has an update.`
        : waitingLine(authorName(waiting.by), waiting.gone)}
    </SkillDialogStrip>
  );
}

/**
 * The update's line goes once it is taken, and its button with it. While the
 * write is out it is `aria-disabled`, not `disabled`, which would drop the
 * focus: the button keeps it, and as it goes hands it to the skill's dialog.
 * Otherwise the Settings dialog behind would take it.
 */
function TakeUpdateButton(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly update: WaitingChange;
}): ReactNode {
  const take = useSkillTakeUpdate(props.environmentId, props.skill);
  const writing = useSkillWriteOnItsWay(props.skill.skillId);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const node = button.current;
    return () => {
      if (node === document.activeElement)
        node?.closest<HTMLElement>('[role="dialog"]')?.focus();
    };
  }, []);
  return (
    <Button
      ref={button}
      type="button"
      size="sm"
      aria-disabled={writing || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!writing) take.mutate(props.update);
      }}
    >
      {take.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="inherit"
        />
      ) : null}
      Take update
    </Button>
  );
}

function SkillPullRequestLine(props: {
  readonly pullRequest: SkillPullRequest;
}): ReactNode {
  const { number, url } = props.pullRequest;
  const openLink = useOpenLink();
  return (
    <SkillDialogStrip
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`View pull request #${String(number)}`}
          onClick={(event) => {
            void openLink(url, "github", event);
          }}
        >
          <ExternalLink aria-hidden />
          View
        </Button>
      }
    >
      {pullRequestLine(props.pullRequest)}
    </SkillDialogStrip>
  );
}

/** A line under the name, and what the person can do about it. */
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
