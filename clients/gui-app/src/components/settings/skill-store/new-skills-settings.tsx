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
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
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
import { AdminOnly } from "./admin-only";
import { NEW_FOLLOWED_SKILL_OPTIONS } from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";
import {
  repositoryName,
  repositoryNameAmong,
  takesPullRequests,
} from "./skill-repository";

/** One way for a skill made here to start, and what picking it asks of the store. */
interface MadeHereOption {
  readonly value: string;
  readonly label: string;
  readonly change: NewSkillsChange;
}

/**
 * How new skills start: one made here, and one that a followed repository
 * adds. Where Traycer may raise pull requests in no followed repository there
 * is nothing to choose for the second, nor a repository to make the first in,
 * so neither is offered.
 */
export function NewSkillsSettings(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly repositories: readonly SkillRepository[];
}): ReactNode {
  const { environmentId, list } = props;
  const { newSkillsIn, reviewer } = list;
  // The one new skills go to stays, also once Traycer can no longer write there.
  const offered = props.repositories.filter(
    (repository) =>
      takesPullRequests(repository) ||
      repository.sourceId === newSkillsIn?.sourceId,
  );
  const target =
    newSkillsIn === null
      ? null
      : (offered.find(({ sourceId }) => sourceId === newSkillsIn.sourceId) ??
        null);
  const writable = target !== null && takesPullRequests(target);
  return (
    <SettingsGroup
      group={SKILLS.definitions.newSkills}
      showTitle
      tone="default"
      dataTestId="skills-settings-new"
      fill={false}
    >
      <SettingsRow
        row={SKILLS.definitions.madeHere}
        status={
          writable && target.isPublic === true
            ? `New skills go to ${repositoryName(target)}, which is public.`
            : undefined
        }
        hint={
          target === null || writable
            ? null
            : `Traycer can't write to ${repositoryName(target)}. New skills can't be saved.`
        }
        controlSpansLine
        control={
          <MadeHereSelect
            environmentId={environmentId}
            reviewer={reviewer}
            value={newSkillsIn?.sourceId ?? list.newSkillsMode}
            options={[
              madeInTraycer("self_evolving", "Used at once"),
              madeInTraycer("supervised", "Wait for approval"),
              ...offered.map((repository) => raisedIn(repository, offered)),
            ]}
          />
        }
      />
      {newSkillsIn === null || target === null ? null : (
        <NewSkillsFolder
          key={target.sourceId}
          environmentId={environmentId}
          reviewer={reviewer}
          repository={target}
          chosenFolder={newSkillsIn.folder}
        />
      )}
      {offered.length === 0 ? null : (
        <SettingsRow
          row={SKILLS.definitions.fromFollowed}
          controlSpansLine
          control={
            <FromFollowedSelect
              environmentId={environmentId}
              reviewer={reviewer}
              propose={list.followedSkillsPropose}
            />
          }
        />
      )}
    </SettingsGroup>
  );
}

function madeInTraycer(mode: NewSkillsMode, label: string): MadeHereOption {
  return {
    value: mode,
    label,
    change: { mode, createdIn: null, followedSkillsPropose: undefined },
  };
}

/**
 * What tells a repository apart from the others offered. The Folder line says
 * where in it, so its folder is named only where two of one repository are
 * offered, and its branch only where they have the same folder too.
 */
function nameAmong(
  offered: readonly SkillRepository[],
  repository: SkillRepository,
): string {
  const shared = offered.some(
    (other) =>
      other.sourceId !== repository.sourceId &&
      repositoryName(other) === repositoryName(repository),
  );
  return shared
    ? repositoryNameAmong(offered, repository)
    : repositoryName(repository);
}

function raisedIn(
  repository: SkillRepository,
  offered: readonly SkillRepository[],
): MadeHereOption {
  const { sourceId } = repository;
  return {
    value: sourceId,
    label: `Pull request in ${nameAmong(offered, repository)}`,
    change: {
      mode: undefined,
      createdIn: { sourceId, folder: null },
      followedSkillsPropose: undefined,
    },
  };
}

function MadeHereSelect(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly value: string;
  readonly options: readonly MadeHereOption[];
}): ReactNode {
  const change = useNewSkillsChange(props.environmentId);
  const saving = change.isPending ? change.variables : null;
  const pressed = props.options.find(({ label }) => label === saving?.value);
  return (
    <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
      {change.isPending ? <MutedAgentSpinner /> : null}
      <AdminOnly reviewer={props.reviewer}>
        <Select
          value={pressed?.value ?? props.value}
          disabled={!props.reviewer}
          onValueChange={(value) => {
            const picked = props.options.find(
              (option) => option.value === value,
            );
            if (picked !== undefined)
              change.mutate({
                change: picked.change,
                setting: SKILLS.definitions.newSkills.label,
                value: picked.label,
              });
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={SKILLS.definitions.madeHere.label}
            className="max-w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {props.options.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </AdminOnly>
    </span>
  );
}

function FromFollowedSelect(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly propose: boolean;
}): ReactNode {
  const change = useNewSkillsChange(props.environmentId);
  const saving = change.isPending ? change.variables.change : null;
  const propose = saving?.followedSkillsPropose ?? props.propose;
  return (
    <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
      {change.isPending ? <MutedAgentSpinner /> : null}
      <SkillModeSelect
        value={propose ? "auto_update_proposing" : "auto_update"}
        options={NEW_FOLLOWED_SKILL_OPTIONS}
        disabled={false}
        memberReadOnly={!props.reviewer}
        pending={false}
        ariaLabel={SKILLS.definitions.fromFollowed.label}
        onChange={(setting) =>
          change.mutate({
            change: {
              mode: undefined,
              createdIn: undefined,
              followedSkillsPropose: setting === "auto_update_proposing",
            },
            setting: SKILLS.definitions.fromFollowed.label,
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
    <SettingsRow
      row={SKILLS.definitions.newSkillsFolder}
      status={
        refused === null ? null : (
          <p id={errorId} role="alert" className="text-destructive">
            {refused}
          </p>
        )
      }
      controlSpansLine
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
    />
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
