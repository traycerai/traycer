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
import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import {
  skillSettingFields,
  type NewSkillsMode,
  type ScannedRepositorySkill,
  type SkillMode,
  type SkillRepositoryFound,
  type SkillRepositorySource,
  type SkillSetting,
  type SkillSource,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { AddSkillFooter, GivenLine } from "./add-skill-parts";
import { NewSkillAppliesTo } from "./applies-to-panel";
import {
  followedSkillOptions,
  skillModeOptions,
  type SkillSettingOption,
} from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";

/** The most skills one import takes. */
const MAX_IMPORT_SELECTION = 64;

type HowTaken = "follow" | "import";

interface FollowChoice {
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
  readonly reviewer: boolean;
  readonly starts: StartSettings;
  /** The environment follows this branch and folder already. */
  readonly followedAlready: boolean;
  /** Opened to import more of it, which leaves nothing to choose between. */
  readonly importsMore: boolean;
  readonly pending: boolean;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
  readonly onFollow: (choice: FollowChoice) => void;
  readonly onImport: (choice: ImportChoice) => void;
}): ReactNode {
  const { found, environment, reviewer, followedAlready, pending } = props;
  const { source, skills, mayPropose } = found;
  const appliesToLabel = useId();
  const [pickedHow, setPickedHow] = useState<HowTaken>(
    mayPropose ? "follow" : "import",
  );
  // What the person set; null while it is what `startsOn` says.
  const [pickedSetting, setPickedSetting] = useState<SkillSetting | null>(null);
  const [appliesTo, setAppliesTo] = useState<AppliesTo>({
    kind: "environment",
  });
  const [ticked, setTicked] = useState(() => tickedAtFirst(skills));
  const [newSkillsHere, setNewSkillsHere] = useState(false);

  const choosesHow = source.refKind === "branch" && !props.importsMore;
  const mayFollow = choosesHow && reviewer && !followedAlready;
  const follows = mayFollow && pickedHow === "follow";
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
            }}
          />
        ) : null}
        <SkillsFound
          skills={skills}
          ticked={follows ? null : ticked}
          disabled={pending}
          onToggle={(name) => setTicked(toggled(ticked, name))}
        />
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4">
          <dt id={appliesToLabel} className="text-muted-foreground">
            Applies to
          </dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-2">
            <NewSkillAppliesTo
              environment={environment}
              labelledBy={appliesToLabel}
              appliesTo={appliesTo}
              disabled={pending}
              onApply={setAppliesTo}
            />
            <SkillModeSelect<SkillSetting>
              value={setting}
              options={settingOptions(found, follows, environment.personal)}
              disabled={pending}
              memberReadOnly={!reviewer}
              pending={false}
              ariaLabel="Skill setting"
              onChange={setPickedSetting}
            />
          </dd>
        </dl>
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
        label={count === 1 ? "Add 1 skill" : `Add ${String(count)} skills`}
        ready={count > 0}
        pending={pending}
        onCancel={props.onCancel}
        onSubmit={submit}
      />
    </>
  );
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
  { source, mayPropose }: SkillRepositoryFound,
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
  const allHere =
    !props.followedAlready &&
    !truncated &&
    skills.every(({ alreadyHere }) => alreadyHere);
  return (
    <>
      {source.refKind === "pinned" ? (
        <p className="text-ui-xs text-muted-foreground">
          Taken at commit {shortSha(source)}. It will not update.
        </p>
      ) : null}
      {props.followedAlready ? (
        <p className="text-ui-xs text-muted-foreground wrap-anywhere">
          {source.label} is followed already. Its new skills come by themselves.
        </p>
      ) : null}
      {allHere ? (
        <p className="text-ui-xs text-muted-foreground">
          All its skills are here already.
          {props.follows ? " Remove them first to follow it." : null}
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

/** The skills found, each with a box to tick; `ticked` null lists them without, when all of them come. */
function SkillsFound(props: {
  readonly skills: readonly ScannedRepositorySkill[];
  readonly ticked: ReadonlySet<string> | null;
  readonly disabled: boolean;
  readonly onToggle: (name: string) => void;
}): ReactNode {
  const { skills, ticked } = props;
  const baseId = useId();
  const full = ticked !== null && importIsFull(skills, ticked);
  return (
    <div
      aria-label="Skills found"
      className="flex max-h-[30dvh] flex-col divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60"
    >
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
        const checked = ticked.has(skill.name);
        const disabled = !comes(skill) || props.disabled || (full && !checked);
        const checkboxId = `${baseId}-${skill.name}`;
        return (
          <label
            key={skill.name}
            htmlFor={checkboxId}
            className={cn(
              "flex items-start gap-2.5 px-3 py-2.5 text-left",
              disabled
                ? "cursor-default opacity-65"
                : "cursor-pointer hover:bg-foreground/3",
            )}
          >
            <Checkbox
              id={checkboxId}
              checked={checked}
              disabled={disabled}
              className="mt-0.5 shrink-0"
              aria-label={skill.name}
              onCheckedChange={() => props.onToggle(skill.name)}
            />
            <FoundSkillWords skill={skill} />
          </label>
        );
      })}
    </div>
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
