import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ChoiceTile,
  ChoiceTileDescription,
  ChoiceTileTitle,
} from "@/components/ui/choice-tile";
import { DialogFooter } from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  newSkillAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type {
  SkillMode,
  SkillRepository,
  SkillRepositoryEmpty,
  SkillRepositoryFound,
  SkillRepositorySource,
  UnreadableSkill,
} from "@/lib/skill-store/skill-store-answers";
import type { FollowedSkillsStart } from "@/lib/skill-store/skill-store-call";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import {
  AddSkillFooter,
  AppliesToField,
  Field,
  Fields,
  GivenLine,
  ModeField,
  RefusalLine,
} from "./add-skill-parts";
import { ChoiceSelect } from "./choice-select";
import { headerCheckboxState } from "./header-checkbox-state";
import { skillCount } from "./skill-count";
import {
  skillModeOptions,
  addedForLine,
  type AddedFor,
} from "./skill-dialog-words";
import { repositoryName, skillsHereFrom } from "./skill-repository";
import {
  followedStarts,
  LATER_SKILLS_ON_OR_OFF,
  type FollowedStart,
} from "./skill-starts";

/** The most skills one import takes. */
const MAX_IMPORT_SELECTION = 64;

type HowTaken = "follow" | "import";

/** Why the last press added nothing, and whether it was to follow. */
export interface AddRefusal {
  readonly words: string;
  readonly follow: boolean;
}

interface FollowChoice extends FollowedSkillsStart {
  readonly appliesTo: AppliesTo;
}

interface ImportChoice {
  readonly appliesTo: AppliesTo;
  /** Null for a member, who picks none: the store starts it as new skills here start. */
  readonly mode: SkillMode | null;
  readonly skillNames: readonly string[];
}

/**
 * A skill of the repository found. `whyNot`: it came from there already, the
 * environment has another one of its name, or only Traycer's may have the name.
 */
interface FoundSkill {
  readonly name: string;
  readonly description: string;
  readonly whyNot: "Already here" | "Name in use" | "Reserved name" | null;
}

/**
 * Add skill once a repository is found: whether to follow it or import from
 * it, which of its skills come in on or are picked, and who gets them on which
 * mode. One without skills yet can only be followed, for those it gets later.
 */
export function FoundRepositoryForm(props: {
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly environment: SkillsPickEnvironment;
  /** The environment's repositories, which say what of this one is here. */
  readonly repositories: readonly SkillRepository[];
  /** The bot whose table Add skill was opened from; null from anywhere else. */
  readonly bot: BotPlace | null;
  readonly reviewer: boolean;
  readonly addedFor: (appliesTo: AppliesTo) => AddedFor;
  readonly pending: boolean;
  readonly refusal: AddRefusal | null;
  readonly onForgetRefusal: () => void;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
  readonly onFollow: (choice: FollowChoice) => void;
  readonly onImport: (choice: ImportChoice) => void;
}): ReactNode {
  const { found, environment, reviewer, pending } = props;
  const { source, unreadable } = found;
  const skills = foundSkills(found, props.repositories);
  const cannotFollow = whyNotFollow(skills, reviewer);
  const mayFollow = source.refKind === "branch" && cannotFollow === null;
  const [pickedHow, setPickedHow] = useState<HowTaken>("follow");
  const follows = mayFollow && pickedHow === "follow";
  // Null until the person picks: it differs for the two ways.
  const [pickedPlaces, setPickedPlaces] = useState<AppliesTo | null>(null);
  const appliesTo = pickedPlaces ?? appliesAtFirst(follows, props.bot);
  const [toFollow, setToFollow] = useState(FOLLOW_AT_FIRST);
  const [toImport, setToImport] = useState<ToImport>({
    names: new Set(),
    // One taken at a commit or tag has no update to wait for.
    mode: source.refKind === "pinned" ? "frozen" : "supervised",
  });
  const addedFor = follows ? "at_once" : props.addedFor(appliesTo);
  // Several, also while one or none is picked, so that the line stays as it is.
  const waitsLine = addedForLine(addedFor, environment.name, 2);
  const shared = { skills, disabled: pending };
  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <FoundLine
            source={source}
            disabled={pending}
            onChange={props.onChangeSource}
          />
          <RepositoryNotes
            found={found}
            importIsFull={!follows && importIsFull(skills, toImport.names)}
          />
        </div>
        <FollowOrImport
          found={found}
          value={follows ? "follow" : "import"}
          cannotFollow={cannotFollow}
          disabled={pending}
          onChange={(how) => {
            setPickedHow(how);
            props.onForgetRefusal();
          }}
        />
        <SkillsList skills={skills} unreadable={unreadable}>
          {follows ? (
            <SkillsToFollow
              {...shared}
              off={toFollow.off}
              onOff={(off) => setToFollow({ ...toFollow, off })}
            />
          ) : (
            <SkillsToImport
              {...shared}
              picked={toImport.names}
              onPicked={(names) => setToImport({ ...toImport, names })}
            />
          )}
        </SkillsList>
        <Fields>
          <AppliesToField
            label="Who gets them"
            environment={environment}
            appliesTo={appliesTo}
            disabled={pending}
            onApply={setPickedPlaces}
          />
          {follows ? (
            <FollowModeField
              found={found}
              start={toFollow.start}
              disabled={pending}
              onStart={(start) => setToFollow({ ...toFollow, start })}
            />
          ) : null}
          {!follows && reviewer ? (
            <ModeField
              mode={toImport.mode}
              options={skillModeOptions(
                source.refKind === "pinned"
                  ? null
                  : { kind: "repo", label: source.label },
              )}
              disabled={pending}
              onMode={(mode) => setToImport({ ...toImport, mode })}
            />
          ) : null}
          <LaterField
            mayFollow={mayFollow}
            follows={follows}
            later={toFollow.later}
            disabled={pending}
            onLater={(later) => setToFollow({ ...toFollow, later })}
          />
        </Fields>
        {waitsLine === null ? null : (
          <p className="text-ui-sm text-muted-foreground wrap-anywhere">
            {waitsLine}
          </p>
        )}
      </div>
      {follows ? (
        <AddSkillFooter
          refusal={refusalBeside(props.refusal, true, reviewer)}
          label="Follow"
          ready={found.outcome === "empty" || skills.some(comes)}
          pending={pending}
          onCancel={props.onCancel}
          onSubmit={() =>
            props.onFollow({
              appliesTo,
              agentsPropose: toFollow.start === "auto_update_proposing",
              startsOff: [...toFollow.off],
              laterOn: toFollow.later === "on",
            })
          }
        />
      ) : (
        <AddSkillFooter
          refusal={refusalBeside(props.refusal, false, reviewer)}
          label={importWords(addedFor, toImport.names.size)}
          ready={toImport.names.size > 0}
          pending={pending}
          onCancel={props.onCancel}
          onSubmit={() =>
            props.onImport({
              appliesTo,
              mode: reviewer ? toImport.mode : null,
              skillNames: [...toImport.names],
            })
          }
        />
      )}
    </>
  );
}

/** What is picked for following. */
interface ToFollow {
  /** The names of the skills that come in off. */
  readonly off: ReadonlySet<string>;
  readonly start: FollowedStart;
  readonly later: "on" | "off";
}

const FOLLOW_AT_FIRST: ToFollow = {
  off: new Set(),
  start: "auto_update",
  later: "on",
};

/** What is picked for an import. */
interface ToImport {
  readonly names: ReadonlySet<string>;
  readonly mode: SkillMode;
}

function FollowModeField(props: {
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly start: FollowedStart;
  readonly disabled: boolean;
  readonly onStart: (start: FollowedStart) => void;
}): ReactNode {
  const { source, mayPropose } = props.found;
  return (
    <Field label="Mode" hidden={null}>
      <ChoiceSelect
        look="field"
        label="Mode"
        value={props.start}
        choices={followedStarts(repositoryName(source), mayPropose, {
          auto_update: "Always as on GitHub. Agents can't edit it.",
          auto_update_proposing:
            "Always as on GitHub. Agents can suggest changes as pull requests.",
        })}
        locked={null}
        disabled={props.disabled}
        onPick={props.onStart}
      />
    </Field>
  );
}

/**
 * Whether a skill that the repository adds later comes in on. Import has no
 * later ones. Where the fields stand under each other its place stays free
 * then, so the window keeps its size.
 */
function LaterField(props: {
  readonly mayFollow: boolean;
  readonly follows: boolean;
  readonly later: "on" | "off";
  readonly disabled: boolean;
  readonly onLater: (later: "on" | "off") => void;
}): ReactNode {
  if (!props.mayFollow) return null;
  return (
    <Field
      label="Skills added later"
      hidden={props.follows ? null : "invisible @md:hidden"}
    >
      <ChoiceSelect
        look="field"
        label="Skills added later"
        value={props.later}
        choices={LATER_SKILLS_ON_OR_OFF}
        locked={null}
        disabled={props.disabled}
        onPick={props.onLater}
      />
    </Field>
  );
}

/** Add skill once a repository is found that is followed already: its skills, and nothing to do. */
export function FollowedRepositoryView(props: {
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly environment: SkillsPickEnvironment;
  /** The same as the environment follows it. */
  readonly followed: SkillRepository;
  /** What came of the press on Follow that leads here; null where none did. */
  readonly refusal: AddRefusal | null;
  readonly onChangeSource: () => void;
  readonly onClose: () => void;
}): ReactNode {
  const { found, environment, followed, refusal } = props;
  const close = useRef<HTMLButtonElement>(null);
  // Follow, which had the keyboard, is gone.
  useEffect(() => {
    if (refusal !== null) close.current?.focus();
  }, [refusal]);
  const described = new Map(
    foundSkills(found, []).map(({ name, description }) => [name, description]),
  );
  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto px-5 py-4">
        <FoundLine
          source={found.source}
          disabled={false}
          onChange={props.onChangeSource}
        />
        <p className="text-ui-sm text-muted-foreground wrap-anywhere">
          {environment.personal
            ? "You already follow"
            : `${environment.name} already follows`}{" "}
          {repositoryName(found.source)}. Turn its skills on or off in Shared.
        </p>
        <SkillsList skills={followed.skills} unreadable={found.unreadable}>
          <ul aria-label="Skills found" className={ROWS}>
            {followed.skills.map(({ skillId, name, on }) => (
              <li key={skillId} className={ROW}>
                <SkillWords
                  name={name}
                  description={described.get(name) ?? ""}
                  dim={!on}
                />
                <Note>{on ? "On" : "Off"}</Note>
              </li>
            ))}
          </ul>
        </SkillsList>
      </div>
      <RefusalLine words={refusal?.words ?? null} />
      <DialogFooter ref={keepNoticesAbove}>
        <Button
          ref={close}
          type="button"
          variant="outline"
          size="default-touch"
          onClick={props.onClose}
        >
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

function foundSkills(
  found: SkillRepositoryFound | SkillRepositoryEmpty,
  repositories: readonly SkillRepository[],
): readonly FoundSkill[] {
  if (found.outcome === "empty") return [];
  const here = skillsHereFrom(found.source, repositories);
  return found.skills.map(({ name, description, alreadyHere, reserved }) => {
    let whyNot: FoundSkill["whyNot"] = null;
    if (alreadyHere) whyNot = here.has(name) ? "Already here" : "Name in use";
    else if (reserved) whyNot = "Reserved name";
    return { name, description, whyNot };
  });
}

function comes({ whyNot }: FoundSkill): boolean {
  return whyNot === null;
}

function whyNotFollow(
  skills: readonly FoundSkill[],
  reviewer: boolean,
): string | null {
  if (!reviewer) return "Only an admin or editor can follow a repository.";
  return skills.some(({ whyNot }) => whyNot === "Already here")
    ? "Some of its skills are imported. Delete those to follow it."
    : null;
}

function importWords(addedFor: AddedFor, picked: number): string {
  const words = addedFor === "once_approved" ? "Ask to add" : "Import";
  return picked === 0 ? words : `${words} ${String(picked)}`;
}

/**
 * A refusal, shown while the form is on what was refused. Whoever is no longer
 * an admin is turned to Import, and then it is all that says why.
 */
function refusalBeside(
  refusal: AddRefusal | null,
  follows: boolean,
  reviewer: boolean,
): string | null {
  if (refusal === null) return null;
  return refusal.follow === follows || !reviewer ? refusal.words : null;
}

/** More skills could come than one import takes, and as many are picked. */
function importIsFull(
  skills: readonly FoundSkill[],
  picked: ReadonlySet<string>,
): boolean {
  return (
    picked.size >= MAX_IMPORT_SELECTION &&
    skills.filter(comes).length > MAX_IMPORT_SELECTION
  );
}

function toggled(
  names: ReadonlySet<string>,
  name: string,
): ReadonlySet<string> {
  const next = new Set(names);
  if (!next.delete(name)) next.add(name);
  return next;
}

/**
 * Following also decides who gets what the repository adds later, so it starts
 * on the whole environment, from a bot's table too.
 */
function appliesAtFirst(follows: boolean, bot: BotPlace | null): AppliesTo {
  return newSkillAppliesTo(follows ? null : bot);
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
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly importIsFull: boolean;
}): ReactNode {
  const { found } = props;
  const notes = [
    found.outcome === "empty"
      ? "No skills yet. They arrive by themselves once the repository has some."
      : null,
    found.source.refKind === "pinned"
      ? `Taken at commit ${shortSha(found.source)}. It will not update.`
      : null,
    found.outcome === "ok" && found.truncated
      ? "Showing the first 500 folders. Paste a folder link if a skill is missing."
      : null,
    props.importIsFull
      ? `Up to ${String(MAX_IMPORT_SELECTION)} skills can be imported at once. Deselect one to choose another.`
      : null,
  ].filter((note) => note !== null);
  return notes.map((note) => (
    <p key={note} className="text-ui-xs text-muted-foreground">
      {note}
    </p>
  ));
}

const HOW_TAKEN: readonly {
  readonly how: HowTaken;
  readonly title: string;
  readonly description: string;
}[] = [
  {
    how: "follow",
    title: "Follow",
    description:
      "GitHub stays the source. Updates and new skills arrive by themselves.",
  },
  {
    how: "import",
    title: "Import",
    description:
      "Traycer becomes the source. You get copies to change here, and can still take GitHub's updates.",
  },
];

/** The two ways, where there are two: a commit or a tag never changes, and a repository without skills has none to copy. */
function FollowOrImport(props: {
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly value: HowTaken;
  /** Why it can't be followed; null when it can. */
  readonly cannotFollow: string | null;
  readonly disabled: boolean;
  readonly onChange: (how: HowTaken) => void;
}): ReactNode {
  const { found } = props;
  const baseId = useId();
  if (found.source.refKind === "pinned" || found.outcome === "empty")
    return null;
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
          const whyOff = how === "follow" ? props.cannotFollow : null;
          const off = whyOff !== null;
          const titleId = `${baseId}-${how}-title`;
          const descriptionId = `${baseId}-${how}-description`;
          return (
            <TooltipWrapper
              key={how}
              label={whyOff}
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

const HEADING =
  "flex min-h-8 items-center gap-2.5 bg-foreground/3 px-3 py-1 text-ui-xs text-muted-foreground";
const ROWS =
  "flex max-h-[30dvh] flex-col divide-y divide-border/60 overflow-y-auto";
const ROW = "flex min-w-0 items-center gap-2.5 px-3 py-1.5 text-ui-sm";

/** The box around the repository's skills, and under them why each that can't be read can't. */
function SkillsList(props: {
  readonly skills: readonly object[];
  readonly unreadable: readonly UnreadableSkill[];
  /** The skills' own list, left out where there are none. */
  readonly children: ReactNode;
}): ReactNode {
  const none = props.skills.length === 0;
  if (none && props.unreadable.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60">
      {none ? null : props.children}
      {props.unreadable.length === 0 ? null : (
        <ul className="max-h-[15dvh] overflow-y-auto">
          {props.unreadable.map(({ file, message }) => (
            <li
              key={file}
              className="px-3 py-1.5 text-ui-xs text-muted-foreground wrap-anywhere"
            >
              {message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Every skill comes, each with the switch it also has in Shared, and one press for all of them. */
function SkillsToFollow(props: {
  readonly skills: readonly FoundSkill[];
  /** The names of those that come in off. */
  readonly off: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onOff: (off: ReadonlySet<string>) => void;
}): ReactNode {
  const { skills, off, disabled, onOff } = props;
  const coming = skills.filter(comes);
  return (
    <>
      {coming.length === 0 ? (
        <p className={HEADING}>
          {skills.some(({ whyNot }) => whyNot === "Name in use")
            ? "These names are in use. Delete those skills to follow it."
            : "These names are Traycer's. Rename the skills in the repository to follow it."}
        </p>
      ) : (
        <div className={cn(HEADING, "justify-between")}>
          <span role="status">
            {skillCount(coming.length)},{" "}
            {off.size === 0 ? "all" : coming.length - off.size} on
          </span>
          <Button
            type="button"
            variant="underlined"
            size="inline-xs"
            disabled={disabled}
            onClick={() =>
              onOff(new Set(off.size === 0 ? coming.map((s) => s.name) : []))
            }
          >
            {off.size === 0 ? "Turn all off" : "Turn all on"}
          </Button>
        </div>
      )}
      <ul aria-label="Skills found" className={ROWS}>
        {skills.map((skill) => {
          const { name, description, whyNot } = skill;
          const on = comes(skill) && !off.has(name);
          return (
            <li key={name}>
              <PressableRow pressable={comes(skill) && !disabled}>
                <SkillWords name={name} description={description} dim={!on} />
                {whyNot === null ? (
                  <Switch
                    aria-label={name}
                    checked={on}
                    disabled={disabled}
                    onCheckedChange={() => onOff(toggled(off, name))}
                  />
                ) : (
                  <Note>{whyNot}</Note>
                )}
              </PressableRow>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** A tick for each skill, which copies it. */
function SkillsToImport(props: {
  readonly skills: readonly FoundSkill[];
  readonly picked: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onPicked: (picked: ReadonlySet<string>) => void;
}): ReactNode {
  const { skills, picked, onPicked } = props;
  const coming = skills.filter(comes);
  const full = importIsFull(skills, picked);
  const all = coming.slice(0, MAX_IMPORT_SELECTION);
  return (
    <>
      <label className={cn(HEADING, "cursor-pointer")}>
        <Checkbox
          aria-label="Pick all"
          checked={
            coming.length === 0 || headerCheckboxState(all.length, picked.size)
          }
          disabled={props.disabled || coming.length === 0}
          onCheckedChange={() =>
            onPicked(
              new Set(
                picked.size === all.length ? [] : all.map(({ name }) => name),
              ),
            )
          }
        />
        <span role="status">{pickedWords(skills, picked.size)}</span>
      </label>
      <ul aria-label="Skills found" className={ROWS}>
        {skills.map((skill) => {
          const { name, description, whyNot } = skill;
          const ticked = picked.has(name);
          const locked = !comes(skill) || (full && !ticked);
          return (
            <li key={name}>
              <PressableRow pressable={!locked && !props.disabled}>
                <Checkbox
                  aria-label={name}
                  checked={ticked || whyNot === "Already here"}
                  disabled={locked || props.disabled}
                  onCheckedChange={() => onPicked(toggled(picked, name))}
                />
                <SkillWords name={name} description={description} dim={false} />
                {whyNot === null ? null : <Note>{whyNot}</Note>}
              </PressableRow>
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** How many are picked, and before that how many there are to pick from. */
function pickedWords(skills: readonly FoundSkill[], picked: number): string {
  const coming = skills.filter(comes).length;
  const here = skills.filter(({ whyNot }) => whyNot === "Already here").length;
  if (here === skills.length) return "All its skills are here";
  if (coming === 0) return "None of its skills can be added";
  const words = [
    here === 0 ? null : `${String(here)} of ${String(skills.length)} here`,
    picked === 0 ? null : `${String(picked)} picked`,
  ].filter((part) => part !== null);
  return words.length === 0
    ? `Pick from ${skillCount(coming)}`
    : words.join(" · ");
}

/** A skill's line, on which a press anywhere is one on its control. */
function PressableRow(props: {
  readonly pressable: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    // The control inside has the skill's name.
    // eslint-disable-next-line jsx-a11y/label-has-associated-control
    <label
      className={cn(
        ROW,
        props.pressable && "cursor-pointer hover:bg-foreground/5",
      )}
    >
      {props.children}
    </label>
  );
}

function SkillWords(props: {
  readonly name: string;
  readonly description: string;
  readonly dim: boolean;
}): ReactNode {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span
        className={cn(
          "truncate font-medium",
          props.dim && "text-muted-foreground",
        )}
      >
        {props.name}
      </span>
      <span className="truncate text-ui-xs text-muted-foreground">
        {props.description}
      </span>
    </span>
  );
}

function Note(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground">
      {props.children}
    </span>
  );
}
