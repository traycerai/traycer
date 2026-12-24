import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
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
import {
  useNewSkillsChange,
  useSkillSettingsChanging,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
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
import {
  repositoryName,
  repositoryNameWithFolder,
  takesPullRequests,
} from "./skill-repository";

/** One value of a setting for new skills, and what picking it asks of the store. */
interface NewSkillsOption {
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
          <NewSkillsSelect
            environmentId={environmentId}
            reviewer={reviewer}
            label={SKILLS.definitions.madeHere.label}
            value={newSkillsIn?.sourceId ?? list.newSkillsMode}
            options={[
              madeInTraycer("self_evolving", "Used at once"),
              madeInTraycer("supervised", "Wait for approval"),
              ...offered.map((repository) =>
                raisedIn(repository, offered, list.newSkillsMode),
              ),
            ]}
          />
        }
      />
      {newSkillsIn === null || target === null ? null : (
        <NewSkillsFolder
          key={target.sourceId}
          environmentId={environmentId}
          reviewer={reviewer}
          mode={list.newSkillsMode}
          sourceId={target.sourceId}
          followedFolder={target.subpath}
          folder={newSkillsIn.folder ?? target.follow?.newSkillsFolder ?? ""}
        />
      )}
      {offered.length === 0 ? null : (
        <SettingsRow
          row={SKILLS.definitions.fromFollowed}
          controlSpansLine
          control={
            <NewSkillsSelect
              environmentId={environmentId}
              reviewer={reviewer}
              label={SKILLS.definitions.fromFollowed.label}
              value={
                list.followedSkillsPropose
                  ? "auto_update_proposing"
                  : "auto_update"
              }
              options={[
                addedByRepository("auto_update", list.newSkillsMode),
                addedByRepository("auto_update_proposing", list.newSkillsMode),
              ]}
            />
          }
        />
      )}
    </SettingsGroup>
  );
}

function madeInTraycer(mode: NewSkillsMode, label: string): NewSkillsOption {
  return {
    value: mode,
    label,
    change: { mode, createdIn: null, followedSkillsPropose: undefined },
  };
}

/** The Folder line says where in the repository, so its folder is named only where two of one repository are offered. */
function raisedIn(
  repository: SkillRepository,
  offered: readonly SkillRepository[],
  mode: NewSkillsMode,
): NewSkillsOption {
  const { sourceId } = repository;
  const name = repositoryName(repository);
  const offeredTwice =
    offered.filter((other) => repositoryName(other) === name).length > 1;
  return {
    value: sourceId,
    label: `Pull request in ${offeredTwice ? repositoryNameWithFolder(repository) : name}`,
    change: {
      mode,
      createdIn: { sourceId, folder: null },
      followedSkillsPropose: undefined,
    },
  };
}

function addedByRepository(
  setting: "auto_update" | "auto_update_proposing",
  mode: NewSkillsMode,
): NewSkillsOption {
  return {
    value: setting,
    label: skillModeLabel(setting),
    change: {
      mode,
      createdIn: undefined,
      followedSkillsPropose: setting === "auto_update_proposing",
    },
  };
}

/**
 * Whether how new skills start cannot be changed just now: another change is
 * on its way, or the list could not be read again. Each change sends along the
 * mode the list has, which another admin may have changed since.
 */
function useNewSkillsHeld(environmentId: string): boolean {
  const changing = useSkillSettingsChanging(environmentId);
  const outdated = useSkillListQuery(environmentId).isError;
  return changing || outdated;
}

function NewSkillsSelect(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly label: string;
  readonly value: string;
  readonly options: readonly NewSkillsOption[];
}): ReactNode {
  const change = useNewSkillsChange(props.environmentId);
  const held = useNewSkillsHeld(props.environmentId);
  return (
    <span className="inline-flex max-w-full items-center gap-2 max-md:flex">
      {change.isPending ? <MutedAgentSpinner /> : null}
      <AdminOnly reviewer={props.reviewer}>
        <Select
          value={props.value}
          disabled={!props.reviewer || held}
          onValueChange={(value) => {
            const picked = props.options.find(
              (option) => option.value === value,
            );
            if (picked !== undefined)
              change.mutate({ change: picked.change, value: picked.label });
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={props.label}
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

/** The path of `folder` from the top of the repository, for one inside the folder followed. */
function pathInRepository(followedFolder: string, folder: string): string {
  return [followedFolder, folder].filter((part) => part !== "").join("/");
}

/**
 * Where in the repository new skills go. It is always in the folder followed,
 * since one made elsewhere would never arrive here. So the row shows the whole
 * path, and only what comes after the folder followed can be typed.
 */
function NewSkillsFolder(props: {
  readonly environmentId: string;
  readonly reviewer: boolean;
  readonly mode: NewSkillsMode;
  readonly sourceId: string;
  /** The folder of the repository that is followed; empty for all of it. */
  readonly followedFolder: string;
  /** The folder in it that new skills go to; empty for the one followed itself. */
  readonly folder: string;
}): ReactNode {
  const { sourceId, followedFolder, folder } = props;
  const [draft, setDraft] = useState<string | null>(null);
  // The field had the keyboard when it closed, so "Change" takes it back.
  const [closedByKey, setClosedByKey] = useState(false);
  const changeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (closedByKey) changeButton.current?.focus();
  }, [closedByKey]);
  const change = useNewSkillsChange(props.environmentId);
  const changing = useSkillSettingsChanging(props.environmentId);
  const held = useNewSkillsHeld(props.environmentId);
  const errorId = useId();
  const refused =
    change.error instanceof NewSkillsFolderRefusedError
      ? `${pathInRepository(followedFolder, change.error.folder)} can't hold skills. Choose another folder.`
      : null;

  const close = (byKey: boolean): void => {
    change.reset();
    setDraft(null);
    setClosedByKey(byKey);
  };
  const save = (byKey: boolean): void => {
    if (draft === null || changing || refused !== null) return;
    const next = draft.trim().replace(/^\/+|\/+$/g, "");
    if (next === folder) {
      close(byKey);
      return;
    }
    change.mutate(
      {
        change: {
          mode: props.mode,
          createdIn: { sourceId, folder: next },
          followedSkillsPropose: undefined,
        },
        value: `${pathInRepository(followedFolder, next)}/`,
      },
      { onSuccess: () => close(byKey) },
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
                  disabled={!props.reviewer || held}
                  onClick={() => {
                    setClosedByKey(false);
                    setDraft(folder);
                  }}
                >
                  Change
                </Button>
              </AdminOnly>
            </>
          ) : (
            <FolderField
              followedFolder={followedFolder}
              value={draft}
              saving={change.isPending}
              errorId={refused === null ? null : errorId}
              onType={(typed) => {
                change.reset();
                setDraft(typed);
              }}
              onSave={save}
              onCancel={() => close(true)}
            />
          )}
        </span>
      }
    />
  );
}

/** The folder being typed: Enter or leaving the field saves it, Escape does not. */
function FolderField(props: {
  readonly followedFolder: string;
  readonly value: string;
  readonly saving: boolean;
  /** What says why it was refused; null while it was not. */
  readonly errorId: string | null;
  readonly onType: (typed: string) => void;
  readonly onSave: (byKey: boolean) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const followedFolderId = useId();
  const cancel = useEffectEvent(props.onCancel);
  useEffect(() => {
    field.current?.focus();
  }, []);
  useEffect(
    () =>
      registerSettingsEscapeConsumer(() => {
        if (document.activeElement !== field.current) return false;
        cancel();
        return true;
      }),
    [],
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
        ref={field}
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
        onBlur={() => props.onSave(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            // Closing hands the focus to "Change", which this same key would press.
            event.preventDefault();
            props.onSave(true);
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
