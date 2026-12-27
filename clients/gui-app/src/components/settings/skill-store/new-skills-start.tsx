import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useNewSkillsChange } from "@/hooks/skill-store/use-skill-settings-mutations";
import type {
  NewSkillsMode,
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import {
  NewSkillsFolderRefusedError,
  type NewSkillsChange,
} from "@/lib/skill-store/skill-store-call";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { AdminOnly } from "./admin-only";
import { NEW_FOLLOWED_SKILL_OPTIONS } from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";
import {
  followedRepositoryName,
  repositoryName,
  takesPullRequests,
} from "./skill-repository";

/** One way for a new skill to start, what that means, and what picking it asks of the store. */
interface StartOption {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly change: NewSkillsChange;
}

/**
 * How a skill that an agent makes starts: used once it is accepted, used at
 * once, or raised as a pull request in a followed repository, and then in
 * which folder there. It stands under the switch it depends on.
 */
export function NewSkillsStart(props: {
  readonly environment: SkillsPickEnvironment;
  readonly list: SkillList;
  readonly repositories: readonly SkillRepository[];
}): ReactNode {
  const { environment, list } = props;
  const { environmentId } = environment;
  const { newSkillsIn, reviewer } = list;
  const change = useNewSkillsChange(environmentId);
  // The one new skills go to stays, also once Traycer can no longer write there.
  const offered = props.repositories.filter(
    (repository) =>
      takesPullRequests(repository) ||
      repository.sourceId === newSkillsIn?.sourceId,
  );
  const options = startOptions(environment, offered);
  const saving = change.isPending ? change.variables : null;
  const value =
    options.find(({ label }) => label === saving?.value)?.value ??
    newSkillsIn?.sourceId ??
    list.newSkillsMode;
  const picked = options.find((option) => option.value === value);
  const target =
    newSkillsIn === null
      ? null
      : (offered.find(({ sourceId }) => sourceId === newSkillsIn.sourceId) ??
        null);
  const cannotWrite = target !== null && !takesPullRequests(target);
  return (
    <div className="flex flex-col gap-3 border-s border-border ps-3.5">
      <NestedSetting
        label={SKILLS.definitions.agentStart.label}
        control={
          <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
            {change.isPending ? <MutedAgentSpinner /> : null}
            <StartSelect
              reviewer={reviewer}
              value={value}
              options={options}
              onPick={({ change: asked, label }) =>
                change.mutate({
                  change: asked,
                  setting: SKILLS.definitions.agentStart.label,
                  value: label,
                })
              }
            />
          </span>
        }
      >
        {cannotWrite ? (
          <p className="font-medium text-warning-foreground">
            {`Traycer can't write to ${repositoryName(target)}. New skills can't be saved.`}
          </p>
        ) : (
          <p>
            {picked?.description}
            {target !== null && target.isPublic === true
              ? ` ${repositoryName(target)} is public.`
              : null}
          </p>
        )}
      </NestedSetting>
      {newSkillsIn === null || target === null ? null : (
        <NewSkillsFolder
          key={target.sourceId}
          environmentId={environmentId}
          reviewer={reviewer}
          repository={target}
          chosenFolder={newSkillsIn.folder}
        />
      )}
    </div>
  );
}

/** A setting under the row it depends on, laid out as a settings row is. */
function NestedSetting(props: {
  readonly label: string;
  readonly control: ReactNode;
  /** What it means as it is set; null for nothing to say. */
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-x-6 gap-y-2",
        SETTINGS_ROW_STACK.container,
      )}
    >
      <div
        className={cn("min-w-[45%] flex-1 space-y-1", SETTINGS_ROW_STACK.label)}
      >
        <div className="font-medium text-foreground">{props.label}</div>
        {props.children === null ? null : (
          <div className="max-w-[72ch] text-ui-sm text-pretty wrap-anywhere text-muted-foreground">
            {props.children}
          </div>
        )}
      </div>
      <div
        className={cn(
          "ml-auto flex max-w-full shrink-0 justify-end",
          SETTINGS_ROW_STACK.control,
          SETTINGS_ROW_STACK.controlLine,
        )}
      >
        {props.control}
      </div>
    </div>
  );
}

function startOptions(
  { personal }: SkillsPickEnvironment,
  offered: readonly SkillRepository[],
): readonly StartOption[] {
  return [
    madeInTraycer(
      "supervised",
      `No agent uses it until ${personal ? "you accept" : "an admin accepts"} it. Later changes wait too.`,
    ),
    madeInTraycer(
      "self_evolving",
      "Agents use it at once, and change it at once.",
    ),
    ...offered.map((repository) => raisedIn(repository, offered)),
  ];
}

function madeInTraycer(mode: NewSkillsMode, description: string): StartOption {
  return {
    value: mode,
    label: skillModeLabel(mode),
    description,
    change: { mode, createdIn: null, followedSkillsPropose: undefined },
  };
}

function raisedIn(
  repository: SkillRepository,
  offered: readonly SkillRepository[],
): StartOption {
  const { sourceId } = repository;
  return {
    value: sourceId,
    label: `Pull request in ${followedRepositoryName(offered, repository)}`,
    description: `Agents open a pull request there. Once it merges, the skill arrives here on ${skillModeLabel("auto_update_proposing")}.`,
    change: {
      mode: undefined,
      createdIn: { sourceId, folder: null },
      followedSkillsPropose: undefined,
    },
  };
}

function StartSelect(props: {
  readonly reviewer: boolean;
  readonly value: string;
  readonly options: readonly StartOption[];
  readonly onPick: (option: StartOption) => void;
}): ReactNode {
  const { options, value } = props;
  return (
    <AdminOnly reviewer={props.reviewer}>
      <Select
        value={value}
        disabled={!props.reviewer}
        onValueChange={(next) => {
          const picked = options.find((option) => option.value === next);
          if (picked !== undefined) props.onPick(picked);
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={SKILLS.definitions.agentStart.label}
          className="max-w-full"
        >
          <SelectValue>
            {options.find((option) => option.value === value)?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent align="end" className="w-[min(90vw,24rem)]">
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              textValue={option.label}
            >
              <span className="flex min-w-0 flex-col gap-0.5 py-1">
                <span className="font-medium wrap-anywhere">
                  {option.label}
                </span>
                <span className="text-ui-xs whitespace-normal text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </AdminOnly>
  );
}

/** What a skill that a followed repository adds starts on. */
export function FollowedStartSelect(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly propose: boolean;
}): ReactNode {
  const change = useNewSkillsChange(props.environmentId);
  const { label } = SKILLS.definitions.followedStart;
  const saving = change.isPending ? change.variables.change : null;
  const propose = saving?.followedSkillsPropose ?? props.propose;
  return (
    <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
      {change.isPending ? <MutedAgentSpinner /> : null}
      <SkillModeSelect
        look="boxed"
        value={propose ? "auto_update_proposing" : "auto_update"}
        options={NEW_FOLLOWED_SKILL_OPTIONS}
        disabled={false}
        memberReadOnly={!props.reviewer}
        pending={false}
        paused={null}
        ariaLabel={label}
        onChange={(setting) =>
          change.mutate({
            change: {
              mode: undefined,
              createdIn: undefined,
              followedSkillsPropose: setting === "auto_update_proposing",
            },
            setting: label,
            value: skillModeLabel(setting),
          })
        }
      />
    </span>
  );
}

/** The path of `folder` from the top of the repository, for one inside the folder followed. */
function pathInRepository(followedFolder: string, folder: string): string {
  return [followedFolder, folder].filter((part) => part !== "").join("/");
}

/** The folder being typed, and the one its field opened with. */
interface FolderDraft {
  readonly openedWith: string;
  readonly typed: string;
}

/**
 * Where in the repository new skills go. It is always in the folder followed,
 * since one made elsewhere would never arrive here. So the row shows the whole
 * path, and only what comes after the folder followed can be typed.
 */
function NewSkillsFolder(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly repository: SkillRepository;
  /** Counted from the folder followed. Null until one is chosen: they go where most of its skills lie. */
  readonly chosenFolder: string | null;
}): ReactNode {
  const { sourceId, subpath: followedFolder, follow } = props.repository;
  const folder = props.chosenFolder ?? follow?.newSkillsFolder ?? "";
  const [draft, setDraft] = useState<FolderDraft | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // The field had the keyboard when it closed, so "Change" takes it back.
  const [closedWithFocus, setClosedWithFocus] = useState(false);
  const changeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (closedWithFocus) changeButton.current?.focus();
  }, [closedWithFocus]);
  const change = useNewSkillsChange(props.environmentId);
  const errorId = useId();
  const refused =
    change.error instanceof NewSkillsFolderRefusedError
      ? `${pathInRepository(followedFolder, change.error.folder)} can't hold skills. Choose another folder.`
      : null;

  const close = (): void => {
    change.reset();
    setDraft(null);
    setClosedWithFocus(document.activeElement === field.current);
  };
  // A folder on its way can't be called back, and a refusal is said here.
  const cancel = (): void => {
    if (!change.isPending) close();
  };
  const save = (): void => {
    if (draft === null || change.isPending || refused !== null) return;
    const next = draft.typed.trim().replace(/^\/+|\/+$/g, "");
    // Left as it was, it must not undo what somebody else chose meanwhile.
    if (next === draft.openedWith || next === folder) {
      close();
      return;
    }
    change.mutate(
      {
        change: {
          mode: undefined,
          createdIn: { sourceId, folder: next },
          followedSkillsPropose: undefined,
        },
        setting: SKILLS.definitions.newSkillsFolder.label,
        value: `${pathInRepository(followedFolder, next)}/`,
      },
      { onSuccess: close },
    );
  };

  return (
    <NestedSetting
      label={SKILLS.definitions.newSkillsFolder.label}
      control={
        <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
          {change.isPending ? <MutedAgentSpinner /> : null}
          {draft === null ? (
            <>
              <span className="min-w-0 truncate font-mono text-ui-sm">
                {`${pathInRepository(followedFolder, folder)}/`}
              </span>
              <AdminOnly reviewer={props.reviewer}>
                <Button
                  ref={changeButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Change the folder"
                  disabled={!props.reviewer}
                  onClick={() => {
                    setClosedWithFocus(false);
                    setDraft({ openedWith: folder, typed: folder });
                  }}
                >
                  Change
                </Button>
              </AdminOnly>
            </>
          ) : (
            <FolderField
              ref={field}
              followedFolder={followedFolder}
              value={draft.typed}
              saving={change.isPending}
              errorId={refused === null ? null : errorId}
              onType={(typed) => {
                change.reset();
                setDraft({ ...draft, typed });
              }}
              onSave={save}
              onCancel={cancel}
            />
          )}
        </span>
      }
    >
      {refused === null ? null : (
        <p id={errorId} role="alert" className="text-destructive">
          {refused}
        </p>
      )}
    </NestedSetting>
  );
}

/** The folder being typed: Enter or leaving the field saves it, Escape does not. */
function FolderField({
  ref,
  ...props
}: {
  readonly ref: RefObject<HTMLInputElement | null>;
  readonly followedFolder: string;
  readonly value: string;
  readonly saving: boolean;
  /** What says why it was refused; null while it was not. */
  readonly errorId: string | null;
  readonly onType: (typed: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const followedFolderId = useId();
  const cancel = useEffectEvent(props.onCancel);
  useEffect(() => {
    ref.current?.focus();
  }, [ref]);
  useEffect(
    () =>
      registerSettingsEscapeConsumer(() => {
        if (document.activeElement !== ref.current) return false;
        cancel();
        return true;
      }),
    [ref],
  );
  return (
    <InputGroup className="w-[min(60vw,18rem)] max-md:min-w-0 max-md:flex-1">
      <InputGroupAddon
        className="max-w-[60%]"
        // A press here would take the focus from the field, which saves it.
        onMouseDown={(event) => event.preventDefault()}
      >
        <span id={followedFolderId} className="truncate font-mono font-normal">
          {props.followedFolder}/
        </span>
      </InputGroupAddon>
      <InputGroupInput
        ref={ref}
        font="mono"
        aria-label={SKILLS.definitions.newSkillsFolder.label}
        aria-invalid={props.errorId !== null}
        aria-describedby={[followedFolderId, props.errorId]
          .filter((id) => id !== null)
          .join(" ")}
        // Not disabled while saving, so a refusal finds the keyboard still here.
        readOnly={props.saving}
        value={props.value}
        onChange={(event) => props.onType(event.target.value)}
        onBlur={(event) => {
          // Still the active element, it lost the keyboard to another window.
          if (document.activeElement === event.currentTarget) return;
          // A field that goes while nothing has the keyboard gives it to the
          // whole window, so what comes next has it first.
          if (event.relatedTarget instanceof HTMLElement)
            event.relatedTarget.focus();
          props.onSave();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Closing hands the focus to "Change", which this same key would press.
            event.preventDefault();
            props.onSave();
          }
          if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
    </InputGroup>
  );
}
