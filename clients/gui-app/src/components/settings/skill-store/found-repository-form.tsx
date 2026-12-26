import { useId, useState, type ReactNode } from "react";
import { GitBranch } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ChoiceTile,
  ChoiceTileDescription,
  ChoiceTileTitle,
} from "@/components/ui/choice-tile";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  newSkillAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import {
  WHO_GETS_IT,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import {
  skillSettingFields,
  type NewSkillsMode,
  type ScannedRepositorySkill,
  type SkillMode,
  type SkillRepositoryEmpty,
  type SkillRepositoryFound,
  type SkillRepositorySource,
  type SkillSetting,
  type SkillSource,
  type UnreadableSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { AddSkillFooter, GivenLine } from "./add-skill-parts";
import { NewSkillAppliesTo } from "./applies-to-panel";
import { headerCheckboxState } from "./header-checkbox-state";
import {
  followedSkillOptions,
  skillModeOptions,
  type SkillSettingOption,
} from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";

/** The most skills one import takes. */
const MAX_IMPORT_SELECTION = 64;

type HowTaken = "follow" | "import";

/** Why the last press added nothing, and whether it was to follow. */
export interface AddRefusal {
  readonly words: string;
  readonly follow: boolean;
}

export interface FollowChoice {
  readonly appliesTo: AppliesTo;
  readonly setting: SkillSetting;
  /** New skills made in the environment become pull requests in the repository. */
  readonly newSkillsHere: boolean;
}

interface ImportChoice {
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode;
  readonly skillNames: readonly string[];
}

/** How skills start in the environment, for a setting nobody picked. */
interface StartSettings {
  readonly newSkillsMode: NewSkillsMode;
  /** For the skills a followed repository adds: agents propose changes to them. */
  readonly followedSkillsPropose: boolean;
}

/**
 * Add skill once a repository is found: whether to follow it or import from
 * it, which of its skills come, who gets them, and the one setting they start
 * on. Following brings every skill, so only an import has boxes to tick.
 */
export function FoundRepositoryForm(props: {
  readonly found: SkillRepositoryFound;
  readonly environment: SkillsPickEnvironment;
  /** The bot whose table Add skill was opened from; null from anywhere else. */
  readonly bot: BotPlace | null;
  readonly reviewer: boolean;
  readonly starts: StartSettings;
  /** The environment follows this branch and folder already. */
  readonly followedAlready: boolean;
  readonly pending: boolean;
  readonly refusal: AddRefusal | null;
  readonly onForgetRefusal: () => void;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
  readonly onFollow: (choice: FollowChoice) => void;
  readonly onImport: (choice: ImportChoice) => void;
}): ReactNode {
  const { found, environment, reviewer, followedAlready, pending } = props;
  const { source, skills, mayPropose } = found;
  const [pickedHow, setPickedHow] = useState<HowTaken>(
    mayPropose ? "follow" : "import",
  );
  // What the person set; null while it is what `startsOn` and `appliesAtFirst` say.
  const [pickedSetting, setPickedSetting] = useState<SkillSetting | null>(null);
  const [pickedPlaces, setPickedPlaces] = useState<AppliesTo | null>(null);
  const [ticked, setTicked] = useState(() => tickedAtFirst(skills));
  const [newSkillsHere, setNewSkillsHere] = useState(false);

  const choosesHow = source.refKind === "branch";
  const mayFollow = choosesHow && reviewer && !followedAlready;
  const follows = mayFollow && pickedHow === "follow";
  const appliesTo = pickedPlaces ?? appliesAtFirst(follows, props.bot);
  const count = follows ? skills.filter(comes).length : ticked.size;
  const setting =
    pickedSetting ?? startsOn(found, follows, reviewer, props.starts);

  const submit = (): void => {
    if (follows)
      props.onFollow({
        appliesTo,
        setting,
        newSkillsHere: mayPropose && newSkillsHere,
      });
    else
      props.onImport({
        appliesTo,
        mode: skillSettingFields(setting).mode,
        skillNames: [...ticked],
      });
  };

  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <FoundLine
            source={source}
            disabled={pending}
            onChange={props.onChangeSource}
          />
          <RepositoryNotes
            found={found}
            follows={follows}
            followedAlready={followedAlready}
            importIsFull={!follows && importIsFull(skills, ticked)}
          />
        </div>
        {choosesHow ? (
          <FollowOrImport
            value={follows ? "follow" : "import"}
            mayFollow={mayFollow}
            reviewer={reviewer}
            disabled={pending}
            onChange={(how) => {
              setPickedHow(how);
              setPickedSetting(null);
              props.onForgetRefusal();
            }}
          />
        ) : null}
        <SkillsFound
          skills={skills}
          unreadable={found.unreadable}
          ticked={follows ? null : ticked}
          disabled={pending}
          onTicked={setTicked}
        />
        <AppliesToLine
          environment={environment}
          appliesTo={appliesTo}
          disabled={pending}
          onApply={setPickedPlaces}
        >
          <SkillModeSelect<SkillSetting>
            look="boxed"
            value={setting}
            options={settingOptions(found, follows, environment.personal)}
            disabled={pending}
            memberReadOnly={!reviewer}
            pending={false}
            paused={null}
            ariaLabel="Skill setting"
            onChange={setPickedSetting}
          />
        </AppliesToLine>
        {follows && mayPropose ? (
          <NewSkillsHereTick
            isPublic={found.isPublic === true}
            checked={newSkillsHere}
            disabled={pending}
            onChange={setNewSkillsHere}
          />
        ) : null}
      </div>
      <AddSkillFooter
        refusal={refusalBeside(props.refusal, follows, reviewer)}
        label={count === 1 ? "Add 1 skill" : `Add ${String(count)} skills`}
        ready={count > 0}
        pending={pending}
        onCancel={props.onCancel}
        onSubmit={submit}
      />
    </>
  );
}

/**
 * Add skill once a repository is found that has no skills yet. There is nothing
 * to import, so it can only be followed, for the skills it gets later.
 */
export function EmptyRepositoryForm(props: {
  readonly found: SkillRepositoryEmpty;
  readonly environment: SkillsPickEnvironment;
  readonly starts: StartSettings;
  /** The environment's new skills go to a repository already, or nobody knows yet whether they do. */
  readonly newSkillsGoElsewhere: boolean;
  /** The environment follows this branch and folder already. */
  readonly followedAlready: boolean;
  readonly pending: boolean;
  readonly refusal: AddRefusal | null;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
  readonly onFollow: (choice: FollowChoice) => void;
}): ReactNode {
  const { found, followedAlready, pending } = props;
  const { source, mayPropose, isPublic, unreadable } = found;
  const [appliesTo, setAppliesTo] = useState<AppliesTo>({
    kind: "environment",
  });
  // What the person set. Until then it is ticked, since following brings nothing
  // to see without it, but not where a box left as it is would do what nobody
  // asked for: take new skills from the repository they go to now, or publish
  // them.
  const [pickedNewSkillsHere, setPickedNewSkillsHere] = useState<
    boolean | null
  >(null);
  const newSkillsHere =
    pickedNewSkillsHere ?? (isPublic === false && !props.newSkillsGoElsewhere);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <FoundLine
            source={source}
            disabled={pending}
            onChange={props.onChangeSource}
          />
          <p className="text-ui-xs text-muted-foreground wrap-anywhere">
            {followedAlready
              ? followedAlreadyWords(source)
              : "No skills here yet. They come by themselves once the repository has some."}
          </p>
        </div>
        {unreadable.length === 0 ? null : (
          <div className="flex max-h-[30dvh] flex-col divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60">
            <UnreadableSkills unreadable={unreadable} />
          </div>
        )}
        {followedAlready ? null : (
          <AppliesToLine
            environment={props.environment}
            appliesTo={appliesTo}
            disabled={pending}
            onApply={setAppliesTo}
          >
            {null}
          </AppliesToLine>
        )}
        {followedAlready || !mayPropose ? null : (
          <NewSkillsHereTick
            isPublic={isPublic === true}
            checked={newSkillsHere}
            disabled={pending}
            onChange={setPickedNewSkillsHere}
          />
        )}
      </div>
      <AddSkillFooter
        refusal={props.refusal?.words ?? null}
        label="Follow"
        ready={!followedAlready}
        pending={pending}
        onCancel={props.onCancel}
        onSubmit={() => {
          // Followed, new skills go here, which would take the tick off again.
          setPickedNewSkillsHere(newSkillsHere);
          props.onFollow({
            appliesTo,
            setting: startsOn(found, true, true, props.starts),
            newSkillsHere: mayPropose && newSkillsHere,
          });
        }}
      />
    </>
  );
}

/** Who gets the skills, with what else is chosen for them beside it. */
function AppliesToLine(props: {
  readonly environment: SkillsPickEnvironment;
  readonly appliesTo: AppliesTo;
  readonly disabled: boolean;
  readonly onApply: (appliesTo: AppliesTo) => void;
  readonly children: ReactNode;
}): ReactNode {
  const labelId = useId();
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4">
      <dt id={labelId} className="text-muted-foreground">
        {WHO_GETS_IT}
      </dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-2">
        <NewSkillAppliesTo
          environment={props.environment}
          labelledBy={labelId}
          appliesTo={props.appliesTo}
          disabled={props.disabled}
          onApply={props.onApply}
        />
        {props.children}
      </dd>
    </dl>
  );
}

/**
 * A refusal, shown while the form is on what was refused. A Follow whose answer
 * was lost turns to Import by itself once the repository is followed. Whoever
 * is no longer an admin is turned to Import too, and then it is all that says why.
 */
function refusalBeside(
  refusal: AddRefusal | null,
  follows: boolean,
  reviewer: boolean,
): string | null {
  if (refusal === null) return null;
  return refusal.follow === follows || !reviewer ? refusal.words : null;
}

/** The skill can come: the environment has none of its name, and the name is not Traycer's. */
function comes(skill: ScannedRepositorySkill): boolean {
  return !skill.alreadyHere && !skill.reserved;
}

function tickedAtFirst(
  skills: readonly ScannedRepositorySkill[],
): ReadonlySet<string> {
  return new Set(
    skills
      .filter(comes)
      .slice(0, MAX_IMPORT_SELECTION)
      .map((skill) => skill.name),
  );
}

function toggled(
  ticked: ReadonlySet<string>,
  name: string,
): ReadonlySet<string> {
  const next = new Set(ticked);
  if (!next.delete(name)) next.add(name);
  return next;
}

/** More skills could come than one import takes, and as many are ticked. */
function importIsFull(
  skills: readonly ScannedRepositorySkill[],
  ticked: ReadonlySet<string>,
): boolean {
  return (
    ticked.size >= MAX_IMPORT_SELECTION &&
    skills.filter(comes).length > MAX_IMPORT_SELECTION
  );
}

/**
 * The setting skills from the repository start on until a reviewer picks
 * another. A member's import starts as the store starts it, whatever is sent:
 * as new skills do here. One taken at a commit or tag has no update to take,
 * so it starts Frozen.
 */
function startsOn(
  { source, mayPropose }: Pick<SkillRepositoryFound, "source" | "mayPropose">,
  follows: boolean,
  reviewer: boolean,
  { newSkillsMode, followedSkillsPropose }: StartSettings,
): SkillSetting {
  if (source.refKind === "pinned") return "frozen";
  if (!reviewer) return newSkillsMode;
  return follows && mayPropose && followedSkillsPropose
    ? "auto_update_proposing"
    : "auto_update";
}

/**
 * Following also decides who gets what the repository adds later, so it starts
 * on the whole environment, from a bot's table too.
 */
function appliesAtFirst(follows: boolean, bot: BotPlace | null): AppliesTo {
  return newSkillAppliesTo(follows ? null : bot);
}

/** One taken at a commit or tag has no repository to update from. */
function settingOptions(
  { source, mayPropose }: SkillRepositoryFound,
  follows: boolean,
  personal: boolean,
): readonly SkillSettingOption<SkillSetting>[] {
  const updatesFrom: SkillSource = { kind: "repo", label: source.label };
  if (follows) return followedSkillOptions(updatesFrom, mayPropose);
  return skillModeOptions(
    source.refKind === "pinned" ? null : updatesFrom,
    personal,
  );
}

function shortSha(source: SkillRepositorySource): string {
  return source.commitSha.slice(0, 7);
}

function FoundLine(props: {
  readonly source: SkillRepositorySource;
  readonly disabled: boolean;
  readonly onChange: () => void;
}): ReactNode {
  const { source } = props;
  return (
    <GivenLine
      icon={GitBranch}
      label={
        source.subpath === ""
          ? source.label
          : `${source.label}/${source.subpath}`
      }
      detail={
        <span className="min-w-0 truncate font-mono text-ui-xs text-muted-foreground">
          · {source.refKind === "pinned" ? shortSha(source) : source.ref}
        </span>
      }
      action="Change"
      disabled={props.disabled}
      onAction={props.onChange}
    />
  );
}

function RepositoryNotes(props: {
  readonly found: SkillRepositoryFound;
  readonly follows: boolean;
  readonly followedAlready: boolean;
  readonly importIsFull: boolean;
}): ReactNode {
  const { source, skills, truncated } = props.found;
  // A repository followed already has its own line for why nothing is left to add.
  const noneComes = !props.followedAlready && !truncated && !skills.some(comes);
  return (
    <>
      {source.refKind === "pinned" ? (
        <p className="text-ui-xs text-muted-foreground">
          Taken at commit {shortSha(source)}. It will not update.
        </p>
      ) : null}
      {props.followedAlready ? (
        <p className="text-ui-xs text-muted-foreground wrap-anywhere">
          {followedAlreadyWords(source)}
        </p>
      ) : null}
      {noneComes ? (
        <p className="text-ui-xs text-muted-foreground">
          {whyNoneComes(skills, props.follows)}
        </p>
      ) : null}
      {truncated ? (
        <p className="text-ui-xs text-muted-foreground">
          Showing the first 500 folders. Paste a folder link if a skill is
          missing.
        </p>
      ) : null}
      {props.importIsFull ? (
        <p className="text-ui-xs text-muted-foreground">
          Up to {MAX_IMPORT_SELECTION} skills can be imported at once. Deselect
          one to choose another.
        </p>
      ) : null}
    </>
  );
}

function followedAlreadyWords({ label }: SkillRepositorySource): string {
  return `${label} is followed already. Its new skills come by themselves.`;
}

function whyNoneComes(
  skills: readonly ScannedRepositorySkill[],
  follows: boolean,
): string {
  if (!skills.every(({ alreadyHere }) => alreadyHere))
    return "None of its skills can be added.";
  return follows
    ? "All its skills are here already. Delete them first to follow it."
    : "All its skills are here already.";
}

const HOW_TAKEN: readonly {
  readonly how: HowTaken;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    how: "follow",
    title: "Follow",
    description: "Git stays the home. Skills update from the repository.",
  },
  {
    how: "import",
    title: "Import",
    description: "Traycer keeps its own copy.",
  },
];

function FollowOrImport(props: {
  readonly value: HowTaken;
  readonly mayFollow: boolean;
  readonly reviewer: boolean;
  readonly disabled: boolean;
  readonly onChange: (how: HowTaken) => void;
}): ReactNode {
  const baseId = useId();
  return (
    <div className="@container">
      <RadioGroup
        aria-label="Follow or import"
        className="@md:grid-cols-2"
        value={props.value}
        disabled={props.disabled}
        onValueChange={(value) => {
          const picked = HOW_TAKEN.find((option) => option.how === value);
          if (picked !== undefined) props.onChange(picked.how);
        }}
      >
        {HOW_TAKEN.map(({ how, title, description }) => {
          const off = how === "follow" && !props.mayFollow;
          const titleId = `${baseId}-${how}-title`;
          const descriptionId = `${baseId}-${how}-description`;
          return (
            <TooltipWrapper
              key={how}
              label={
                off && !props.reviewer
                  ? "Only an admin can follow a repository."
                  : null
              }
              side="bottom"
              sideOffset={undefined}
              align="start"
            >
              <div className={cn("grid", off && "opacity-60")}>
                <ChoiceTile
                  onClick={() => {
                    if (!off && !props.disabled && how !== props.value)
                      props.onChange(how);
                  }}
                >
                  <RadioGroupItem
                    value={how}
                    aria-labelledby={titleId}
                    aria-describedby={descriptionId}
                    disabled={off || props.disabled}
                  />
                  <ChoiceTileTitle id={titleId}>{title}</ChoiceTileTitle>
                  <ChoiceTileDescription id={descriptionId}>
                    {description}
                  </ChoiceTileDescription>
                </ChoiceTile>
              </div>
            </TooltipWrapper>
          );
        })}
      </RadioGroup>
    </div>
  );
}

function NewSkillsHereTick(props: {
  readonly isPublic: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  const id = useId();
  const publicId = `${id}-public`;
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-0.5">
      <Checkbox
        id={id}
        aria-describedby={props.isPublic ? publicId : undefined}
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={(value) => props.onChange(value === true)}
      />
      <label htmlFor={id} className="cursor-pointer">
        New skills become pull requests here
      </label>
      {props.isPublic ? (
        <p
          id={publicId}
          className="col-start-2 text-ui-xs text-muted-foreground"
        >
          This repository is public.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The skills found, each with a box to tick and one for all of them; `ticked`
 * null lists them without, when all of them come.
 */
function SkillsFound(props: {
  readonly skills: readonly ScannedRepositorySkill[];
  readonly unreadable: readonly UnreadableSkill[];
  readonly ticked: ReadonlySet<string> | null;
  readonly disabled: boolean;
  readonly onTicked: (ticked: ReadonlySet<string>) => void;
}): ReactNode {
  const { skills, ticked, onTicked } = props;
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const coming = skills.filter(comes).length;
  const full = ticked !== null && importIsFull(skills, ticked);
  const unread = props.unreadable.length;
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-md border border-border/60"
    >
      <div className="flex items-center gap-2.5 px-3 py-2">
        {ticked === null ? null : (
          <SelectAll
            tickedCount={ticked.size}
            tickableCount={Math.min(coming, MAX_IMPORT_SELECTION)}
            allHere={skills.every(({ alreadyHere }) => alreadyHere)}
            disabled={props.disabled}
            onChange={(all) =>
              onTicked(all ? tickedAtFirst(skills) : new Set())
            }
          />
        )}
        <span id={headingId} className="text-ui-sm font-semibold">
          Skills found
        </span>
        <span className="ms-auto flex gap-3 text-ui-xs text-muted-foreground tabular-nums">
          {/* Which and why stands at the end of the list, out of sight in a long one. */}
          {unread === 0 ? null : (
            <span>
              {unread === 1
                ? "1 skill can't be read"
                : `${String(unread)} skills can't be read`}
            </span>
          )}
          {coming === 0 ? null : (
            <span>
              {ticked === null
                ? coming
                : `${String(ticked.size)} of ${String(coming)}`}
            </span>
          )}
        </span>
      </div>
      <div className="flex max-h-[30dvh] flex-col divide-y divide-border/60 overflow-y-auto">
        {skills.map((skill) => {
          if (ticked === null)
            return (
              <div
                key={skill.name}
                className={cn("px-3 py-2.5", !comes(skill) && "opacity-65")}
              >
                <FoundSkillWords skill={skill} />
              </div>
            );
          // One that is here is ticked and stays so: it is not among the
          // `ticked`, which are what the import adds.
          const checked = skill.alreadyHere || ticked.has(skill.name);
          const disabled =
            !comes(skill) || props.disabled || (full && !checked);
          const checkboxId = `${baseId}-${skill.name}`;
          return (
            <label
              key={skill.name}
              htmlFor={checkboxId}
              className={cn(
                "flex items-start gap-2.5 px-3 py-2.5 text-left",
                disabled
                  ? "cursor-default"
                  : "cursor-pointer hover:bg-foreground/3",
                disabled && !skill.alreadyHere && "opacity-65",
              )}
            >
              <Checkbox
                id={checkboxId}
                checked={checked}
                disabled={disabled}
                className="mt-0.5 shrink-0"
                aria-label={skill.name}
                onCheckedChange={() => onTicked(toggled(ticked, skill.name))}
              />
              <FoundSkillWords skill={skill} />
            </label>
          );
        })}
        <UnreadableSkills unreadable={props.unreadable} />
      </div>
    </div>
  );
}

/** Why each skill that can't be read can't, a line each. */
function UnreadableSkills(props: {
  readonly unreadable: readonly UnreadableSkill[];
}): ReactNode {
  return props.unreadable.map(({ file, message }) => (
    <p
      key={file}
      className="px-3 py-2.5 text-ui-xs text-muted-foreground wrap-anywhere"
    >
      {message}
    </p>
  ));
}

/** Ticks as many skills as one import takes, or none once some are. */
function SelectAll(props: {
  readonly tickedCount: number;
  readonly tickableCount: number;
  /** Each of them is in the environment, so all are ticked and none can be. */
  readonly allHere: boolean;
  readonly disabled: boolean;
  readonly onChange: (all: boolean) => void;
}): ReactNode {
  const { tickedCount, tickableCount } = props;
  const anyTicked = tickedCount > 0;
  const label = anyTicked ? "Clear selection" : "Select all";
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      {/* The tooltip's own state would take the place of the box's, which draws its fill. */}
      <span className="flex shrink-0">
        <Checkbox
          checked={
            props.allHere || headerCheckboxState(tickableCount, tickedCount)
          }
          disabled={props.disabled || tickableCount === 0}
          aria-label={label}
          onCheckedChange={() => props.onChange(!anyTicked)}
        />
      </span>
    </TooltipWrapper>
  );
}

function FoundSkillWords(props: {
  readonly skill: ScannedRepositorySkill;
}): ReactNode {
  const { skill } = props;
  let whyNot: string | null = null;
  if (skill.alreadyHere) whyNot = "Already here";
  else if (skill.reserved) whyNot = "Reserved name";
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-ui-sm font-medium wrap-anywhere">
          {skill.name}
        </span>
        {whyNot === null ? null : (
          <Badge variant="muted" size="xs">
            {whyNot}
          </Badge>
        )}
      </span>
      <span className="line-clamp-2 text-ui-xs text-muted-foreground wrap-anywhere">
        {skill.description}
      </span>
    </span>
  );
}
