import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
} from "@/components/settings/environment/configuration-source";
import { GithubFeedback } from "@/components/settings/environment/github-connector-row";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import { useId, useRef, useState, type ReactNode } from "react";
import { Folder, GitBranch, Upload } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillAdd,
  useSkillRepositoryImport,
  useSkillRepositoryScan,
} from "@/hooks/skill-store/use-skill-store-writes";
import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import {
  isLeftOut,
  notASkill,
  readSkillDrop,
  type DroppedEntry,
  type DroppedSkill,
  type SkillDrop,
  type SkillFolderFile,
} from "@/lib/skill-store/skill-drop";
import {
  skillName,
  type ScannedRepositorySkill,
  type NewSkillsMode,
  type SkillMode,
  type SkillRepositoryScanAnswer,
  type SkillRepositorySource,
} from "@/lib/skill-store/skill-store-answers";
import { SkillRepositoryUnreadableError } from "@/lib/skill-store/skill-store-call";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import { AppliesToPopover } from "./applies-to-panel";
import {
  NAME_ALREADY_HERE,
  NAME_IS_TRAYCERS,
  notASkillLine,
  skillModeOptions,
} from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";

const MAX_IMPORT_SELECTION = 64;

function initialSelectedRepositorySkills(
  skills: readonly ScannedRepositorySkill[],
): ReadonlySet<string> {
  const initial = new Set<string>();
  for (const skill of skills) {
    if (
      !skill.alreadyHere &&
      !skill.reserved &&
      initial.size < MAX_IMPORT_SELECTION
    ) {
      initial.add(skill.name);
    }
  }
  return initial;
}

function toggleRepositorySkillSelection(
  current: ReadonlySet<string>,
  name: string,
): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(name)) next.delete(name);
  else if (next.size < MAX_IMPORT_SELECTION) next.add(name);
  return next;
}

function unreadableRepositoryMessage(
  canShowConnect: boolean,
  canConnect: boolean,
  personal: boolean,
): string {
  if (canShowConnect) {
    return "Traycer can't see this repository. If it is private, connect it.";
  }
  if (personal || canConnect) {
    return "Traycer can't see this repository.";
  }
  return "Traycer can't see this repository. If it is private, ask an admin to connect it.";
}

/**
 * Add skill: either a skill folder, a .zip or a SKILL.md dropped or chosen,
 * or importing skills from a GitHub repository (`owner/repo`, repo URL,
 * folder URL, or fixed commit URL).
 */
export function AddSkillDialog(props: {
  readonly environment: SkillsPickEnvironment;
  /** The repository its box starts with (`owner/repo`); null for an empty one. */
  readonly repository: string | null;
  /** What was added shows on this tab: in the list once it is in use, in Activity while it is a pull request. */
  readonly onAdded: (shownOn: "skills" | "activity") => void;
  readonly onClose: () => void;
}): ReactNode {
  const { environment } = props;
  const [drop, setDrop] = useState<SkillDrop | null>(null);
  const [repoInput, setRepoInput] = useState(props.repository ?? "");
  const [scanResult, setScanResult] =
    useState<SkillRepositoryScanAnswer | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  // What was given last: a slower file read or repository scan started before
  // a later action is dropped when it ends.
  const latestRead = useRef(0);
  const [appliesTo, setAppliesTo] = useState<AppliesTo>({
    kind: "environment",
  });
  const [repoAppliesTo, setRepoAppliesTo] = useState<AppliesTo>({
    kind: "environment",
  });
  const [selectedNames, setSelectedNames] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const list = useSkillListQuery(environment.environmentId);
  const newSkillsMode: NewSkillsMode =
    list.data?.newSkillsMode ?? "self_evolving";
  const reviewer = list.data?.reviewer ?? environment.personal;
  // What the reviewer picked for what they are adding; null until they do.
  // Anyone else's skill starts as the store says.
  const [pickedMode, setPickedMode] = useState<SkillMode | null>(null);
  const addMode = pickedMode ?? newSkillsMode;
  // One taken at a commit or tag has nothing to follow, so it starts Frozen.
  const pinned =
    scanResult?.outcome === "ok" && scanResult.source.refKind === "pinned";
  const importMode = pickedMode ?? (pinned ? "frozen" : newSkillsMode);

  const mark = useJustAddedSkillStore((state) => state.mark);
  const markMany = useJustAddedSkillStore((state) => state.markMany);
  const add = useSkillAdd(environment.environmentId);
  const scan = useSkillRepositoryScan(environment.environmentId);
  const repoImport = useSkillRepositoryImport(environment.environmentId);
  const names = useEnvironmentSkillNames(environment.environmentId);

  const busy = add.isPending || repoImport.isPending;

  const show = (reading: Promise<SkillDrop>): void => {
    if (busy) return;
    latestRead.current += 1;
    const read = latestRead.current;
    void reading.then((next) => {
      if (read === latestRead.current) {
        setScanResult(null);
        setScanError(null);
        setPickedMode(null);
        setDrop(next);
      }
    });
  };

  const handleFindSkills = (): void => {
    const trimmed = repoInput.trim();
    if (trimmed.length === 0 || scan.isPending || busy) return;
    latestRead.current += 1;
    const generation = latestRead.current;
    setScanError(null);
    scan.mutate(trimmed, {
      onSuccess: (answer) => {
        if (generation !== latestRead.current) return;
        setScanResult(answer);
        if (answer.outcome === "ok") {
          setSelectedNames(initialSelectedRepositorySkills(answer.skills));
          setRepoAppliesTo({ kind: "environment" });
          setPickedMode(null);
        }
      },
      onError: (error) => {
        if (generation !== latestRead.current) return;
        setScanResult(null);
        setScanError(
          error instanceof SkillRepositoryUnreadableError
            ? error.message
            : "Couldn't read this repository. Try again in a moment.",
        );
      },
    });
  };

  const { github, handleConnectGithub } = useSkillGithub({
    environmentId: environment.environmentId,
    repoInput,
    scanResult,
    blocked: busy || scan.isPending || drop !== null,
    latestRead,
    rescan: handleFindSkills,
  });

  const handleAddSkill = (skill: DroppedSkill): void => {
    latestRead.current += 1;
    add.mutate(
      { skill, appliesTo, mode: reviewer ? addMode : null },
      {
        // After the list is read again, so the new row's tint starts as the row shows.
        onSettled: (result) => {
          if (result?.kind !== "written") return;
          const { answer } = result;
          if (answer.outcome === "live" || answer.outcome === "live_here") {
            mark(answer.skillId);
            props.onAdded("skills");
          }
          props.onClose();
        },
      },
    );
  };

  const handleImportSkills = (
    okScan: Extract<SkillRepositoryScanAnswer, { readonly outcome: "ok" }>,
  ): void => {
    const skillNames = okScan.skills
      .filter((skill) => selectedNames.has(skill.name))
      .map((skill) => skill.name);
    if (skillNames.length === 0) return;
    latestRead.current += 1;
    repoImport.mutate(
      {
        source: {
          owner: okScan.source.owner,
          repo: okScan.source.repo,
          refKind: okScan.source.refKind,
          ref: okScan.source.ref,
          commitSha: okScan.source.commitSha,
          subpath: okScan.source.subpath,
        },
        skillNames,
        appliesTo: repoAppliesTo,
        mode: importMode,
      },
      {
        onSettled: (result) => {
          if (result === undefined) return;
          const liveIds = result.skills
            .filter((item) => item.status === "live")
            .map((item) => item.skillId);
          if (liveIds.length > 0) {
            markMany(liveIds);
            props.onAdded("skills");
          }
          props.onClose();
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        showCloseButton={!busy}
        aria-describedby={undefined}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <div className="flex min-w-0 items-baseline gap-2">
            <DialogTitle>Add skill</DialogTitle>
            <span className="min-w-0 truncate text-muted-foreground">
              {environment.name}
            </span>
          </div>
        </DialogHeader>
        <AddSkillDialogBody
          environment={environment}
          drop={drop}
          appliesTo={appliesTo}
          names={names}
          adding={add.isPending}
          repoInput={repoInput}
          scanning={scan.isPending}
          scanResult={scanResult}
          scanError={scanError}
          selectedNames={selectedNames}
          repoAppliesTo={repoAppliesTo}
          addMode={addMode}
          importMode={importMode}
          memberReadOnly={!reviewer}
          importing={repoImport.isPending}
          onReadDrop={show}
          onAppliesTo={setAppliesTo}
          onReplaceDrop={() => {
            latestRead.current += 1;
            setDrop(null);
          }}
          onAddSkill={handleAddSkill}
          onRepoInputChange={(next) => {
            latestRead.current += 1;
            setRepoInput(next);
            if (scanResult !== null) setScanResult(null);
            if (scanError !== null) setScanError(null);
          }}
          onFindSkills={handleFindSkills}
          githubBusy={github.busy}
          onConnectGithub={handleConnectGithub}
          onToggleSkill={(name) =>
            setSelectedNames((current) =>
              toggleRepositorySkillSelection(current, name),
            )
          }
          onRepoAppliesTo={setRepoAppliesTo}
          onMode={setPickedMode}
          onChangeSource={() => {
            latestRead.current += 1;
            setScanResult(null);
            setScanError(null);
          }}
          onImportSkills={handleImportSkills}
          onCancel={props.onClose}
        />
        <GithubFeedback connection={github} relink={null} />
      </DialogContent>
    </Dialog>
  );
}

function AddSkillDialogBody(props: {
  readonly environment: SkillsPickEnvironment;
  readonly drop: SkillDrop | null;
  readonly appliesTo: AppliesTo;
  readonly names: ReadonlySet<string> | null;
  readonly adding: boolean;
  readonly repoInput: string;
  readonly scanning: boolean;
  readonly scanResult: SkillRepositoryScanAnswer | null;
  readonly scanError: string | null;
  readonly selectedNames: ReadonlySet<string>;
  readonly repoAppliesTo: AppliesTo;
  readonly addMode: SkillMode;
  readonly importMode: SkillMode;
  readonly memberReadOnly: boolean;
  readonly importing: boolean;
  readonly onReadDrop: (reading: Promise<SkillDrop>) => void;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onReplaceDrop: () => void;
  readonly onAddSkill: (skill: DroppedSkill) => void;
  readonly onRepoInputChange: (next: string) => void;
  readonly onFindSkills: () => void;
  readonly githubBusy: boolean;
  readonly onConnectGithub: (() => void) | null;
  readonly onToggleSkill: (name: string) => void;
  readonly onRepoAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onMode: (mode: SkillMode) => void;
  readonly onChangeSource: () => void;
  readonly onImportSkills: (
    okScan: Extract<SkillRepositoryScanAnswer, { readonly outcome: "ok" }>,
  ) => void;
  readonly onCancel: () => void;
}): ReactNode {
  if (props.drop?.kind === "skill") {
    const skill = props.drop;
    return (
      <ReadSkillForm
        skill={skill}
        environment={props.environment}
        appliesTo={props.appliesTo}
        mode={props.addMode}
        memberReadOnly={props.memberReadOnly}
        namesRead={props.names !== null}
        nameRefused={
          props.adding ? null : whyNameRefused(skill.name, props.names)
        }
        pending={props.adding || props.importing}
        onAppliesTo={props.onAppliesTo}
        onMode={props.onMode}
        onReplace={props.onReplaceDrop}
        onCancel={props.onCancel}
        onAdd={() => props.onAddSkill(skill)}
      />
    );
  }
  if (props.scanResult?.outcome === "ok") {
    const okScan = props.scanResult;
    return (
      <RepositoryImportForm
        source={okScan.source}
        skills={okScan.skills}
        truncated={okScan.truncated}
        environment={props.environment}
        selected={props.selectedNames}
        appliesTo={props.repoAppliesTo}
        mode={props.importMode}
        memberReadOnly={props.memberReadOnly}
        pending={props.importing}
        onToggle={props.onToggleSkill}
        onAppliesTo={props.onRepoAppliesTo}
        onMode={props.onMode}
        onChangeSource={props.onChangeSource}
        onCancel={props.onCancel}
        onImport={() => props.onImportSkills(okScan)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <DropArea
        notASkill={props.drop?.label ?? null}
        onRead={props.onReadDrop}
      />
      <div className="flex items-center gap-3 text-ui-xs text-muted-foreground">
        <div className="h-px flex-1 bg-border/60" />
        <span>or</span>
        <div className="h-px flex-1 bg-border/60" />
      </div>
      <RepositoryInputSection
        value={props.repoInput}
        scanning={props.scanning}
        scanResult={props.scanResult}
        scanError={props.scanError}
        personal={props.environment.personal}
        onChange={props.onRepoInputChange}
        onSubmit={props.onFindSkills}
        githubBusy={props.githubBusy}
        onConnectGithub={props.onConnectGithub}
      />
    </div>
  );
}

/**
 * Why a skill cannot be added under `name`; null when it can. `taken` is null
 * until the environment's names are read.
 */
function whyNameRefused(
  name: string,
  taken: ReadonlySet<string> | null,
): string | null {
  if (name.startsWith("traycer-")) return NAME_IS_TRAYCERS;
  return taken?.has(name) === true ? NAME_ALREADY_HERE : null;
}

/**
 * Every name the environment's skills go by, as the page lists them. Null
 * until the list is read: the store does not refuse a name already in use, so
 * Add waits for it.
 */
function useEnvironmentSkillNames(
  environmentId: string,
): ReadonlySet<string> | null {
  const list = useSkillListQuery(environmentId);
  if (list.data === undefined || list.data === null) return null;
  return new Set(list.data.skills.map(skillName));
}

function DropArea(props: {
  /** What was last given, when it was not a skill. */
  readonly notASkill: string | null;
  readonly onRead: (reading: Promise<SkillDrop>) => void;
}): ReactNode {
  const chooser = useRef<HTMLInputElement>(null);
  const folderChooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div>
      <div
        className={cn(
          "flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-7 text-center text-muted-foreground transition-colors",
          dragging && "border-primary bg-primary/10",
          !dragging &&
            (props.notASkill === null ? "border-border" : "border-destructive"),
        )}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (
            !event.currentTarget.contains(
              event.relatedTarget instanceof Node ? event.relatedTarget : null,
            )
          )
            setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const given = droppedEntries(event.dataTransfer);
          if (given.length > 0) props.onRead(readGiven(given));
        }}
      >
        <Upload aria-hidden className="size-5" />
        <p>Drop a skill folder, a .zip or a SKILL.md</p>
        {props.notASkill === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {notASkillLine(props.notASkill)}
          </p>
        )}
        <input
          ref={chooser}
          type="file"
          accept=".zip,.md"
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.item(0) ?? null;
            event.target.value = "";
            if (file !== null)
              props.onRead(
                readGiven([{ name: file.name, entry: fileEntry(file) }]),
              );
          }}
        />
        <input
          ref={(input) => {
            folderChooser.current = input;
            // React has no prop for it; without it the picker chooses files.
            input?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const given = chosenInFolderPicker(event.target.files);
            event.target.value = "";
            if (given.length > 0) props.onRead(readGiven(given));
          }}
        />
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => chooser.current?.click()}
          >
            Choose file
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => folderChooser.current?.click()}
          >
            Choose folder
          </Button>
        </div>
      </div>
    </div>
  );
}

function RepositoryInputSection(props: {
  readonly value: string;
  readonly scanning: boolean;
  readonly scanResult: SkillRepositoryScanAnswer | null;
  readonly scanError: string | null;
  readonly personal: boolean;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly githubBusy: boolean;
  readonly onConnectGithub: (() => void) | null;
}): ReactNode {
  const inputId = useId();
  const hasError =
    props.scanError !== null ||
    (props.scanResult !== null && props.scanResult.outcome !== "ok");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <label htmlFor={inputId} className="text-ui-sm font-medium">
        From a repository
      </label>
      <div className="flex min-w-0 items-center gap-2">
        <Input
          id={inputId}
          type="text"
          value={props.value}
          disabled={props.scanning}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={hasError || undefined}
          placeholder="owner/repo, or a link to a repository or a folder in it"
          className="min-w-0 flex-1"
          onChange={(event) => props.onChange(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          disabled={props.value.trim().length === 0 || props.scanning}
        >
          {props.scanning ? <MutedAgentSpinner /> : null}
          Find skills
        </Button>
      </div>
      <RepositoryScanFeedback
        scanError={props.scanError}
        scanResult={props.scanResult}
        personal={props.personal}
        githubBusy={props.githubBusy}
        onConnectGithub={props.onConnectGithub}
      />
    </form>
  );
}

function RepositoryScanFeedback(props: {
  readonly scanError: string | null;
  readonly scanResult: SkillRepositoryScanAnswer | null;
  readonly personal: boolean;
  readonly githubBusy: boolean;
  readonly onConnectGithub: (() => void) | null;
}): ReactNode {
  if (props.scanError !== null) {
    return (
      <p role="alert" className="text-ui-xs text-destructive">
        {props.scanError}
      </p>
    );
  }
  const result = props.scanResult;
  if (result === null || result.outcome === "ok") return null;
  if (result.outcome === "unreadable") {
    const connectHandler = result.canConnect ? props.onConnectGithub : null;
    const message = unreadableRepositoryMessage(
      connectHandler !== null,
      result.canConnect,
      props.personal,
    );
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-ui-xs text-destructive"
      >
        <span className="min-w-0 flex-1">{message}</span>
        {connectHandler !== null ? (
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={props.githubBusy}
            onClick={connectHandler}
          >
            {props.githubBusy ? <MutedAgentSpinner /> : null}
            Connect GitHub
          </Button>
        ) : null}
      </div>
    );
  }
  let message =
    "No skills found here. A skill folder needs a SKILL.md with a name and a description.";
  if (result.outcome === "unsupported_host") {
    message = "Only GitHub repositories are supported right now.";
  } else if (result.outcome === "invalid_input") {
    message = "Enter owner/repo or a GitHub link to a repository or folder.";
  }
  return (
    <p role="alert" className="text-ui-xs text-destructive">
      {message}
    </p>
  );
}

function RepositoryImportForm(props: {
  readonly source: SkillRepositorySource;
  readonly skills: readonly ScannedRepositorySkill[];
  readonly truncated: boolean;
  readonly environment: SkillsPickEnvironment;
  readonly selected: ReadonlySet<string>;
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode;
  readonly memberReadOnly: boolean;
  readonly pending: boolean;
  readonly onToggle: (name: string) => void;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onMode: (mode: SkillMode) => void;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
  readonly onImport: () => void;
}): ReactNode {
  const { source } = props;
  const appliesToLabel = useId();
  const changesLabel = useId();
  const [choosing, setChoosing] = useState(false);
  const shortSha = source.commitSha.slice(0, 7);
  const refBadge = source.refKind === "pinned" ? shortSha : source.ref;
  const selectedCount = props.skills.filter((skill) =>
    props.selected.has(skill.name),
  ).length;
  const eligibleCount = props.skills.filter(
    (skill) => !skill.alreadyHere && !skill.reserved,
  ).length;
  const selectionLimitReached =
    eligibleCount > MAX_IMPORT_SELECTION &&
    selectedCount >= MAX_IMPORT_SELECTION;
  const followSourceLabel = source.refKind === "branch" ? source.label : null;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/3 py-1 ps-2.5 pe-1">
            <GitBranch
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate font-mono text-ui-xs">
              {source.label}
              {source.subpath.length > 0 ? `/${source.subpath}` : ""}
            </span>
            <span className="min-w-0 truncate font-mono text-ui-xs text-muted-foreground">
              · {refBadge}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ms-auto shrink-0"
              disabled={props.pending}
              onClick={props.onChangeSource}
            >
              Change
            </Button>
          </div>
          {source.refKind === "pinned" ? (
            <p className="text-ui-xs text-muted-foreground">
              Taken at commit {shortSha}. It will not update.
            </p>
          ) : null}
          {props.truncated ? (
            <p className="text-ui-xs text-muted-foreground">
              Showing the first 500 folders. Paste a folder link if a skill is
              missing.
            </p>
          ) : null}
          {selectionLimitReached ? (
            <p className="text-ui-xs text-muted-foreground">
              Up to {MAX_IMPORT_SELECTION} skills can be imported at once.
              Deselect one to choose another.
            </p>
          ) : null}
        </div>

        <div
          aria-label="Skills found"
          className="flex max-h-[30dvh] flex-col divide-y divide-border/60 overflow-y-auto rounded-md border border-border/60"
        >
          {props.skills.map((skill) => {
            const checked =
              !skill.alreadyHere &&
              !skill.reserved &&
              props.selected.has(skill.name);
            const disabled =
              skill.alreadyHere ||
              skill.reserved ||
              props.pending ||
              (!checked && selectionLimitReached);
            const checkboxId = `${appliesToLabel}-${skill.name}`;
            let statusLabel: string | null = null;
            if (skill.alreadyHere) statusLabel = "Already here";
            else if (skill.reserved) statusLabel = "Reserved name";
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
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="font-mono text-ui-sm font-medium wrap-anywhere">
                      {skill.name}
                    </span>
                    {statusLabel === null ? null : (
                      <Badge variant="muted" size="xs">
                        {statusLabel}
                      </Badge>
                    )}
                  </span>
                  <span className="line-clamp-2 text-ui-xs text-muted-foreground wrap-anywhere">
                    {skill.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3">
          <dt id={appliesToLabel} className="text-muted-foreground">
            Applies to
          </dt>
          <dd className="min-w-0">
            <AppliesToPopover
              environment={props.environment}
              appliesTo={props.appliesTo}
              appliesNow={null}
              place={{ labelledBy: appliesToLabel }}
              trigger={null}
              open={choosing}
              onOpenChange={setChoosing}
              disabled={props.pending}
              unavailable={null}
              pending={false}
              onApply={(next) => {
                setChoosing(false);
                props.onAppliesTo(next);
              }}
            />
          </dd>
          <dt id={changesLabel} className="text-muted-foreground">
            Changes
          </dt>
          <dd className="min-w-0">
            <SkillModeSelect
              value={props.mode}
              options={skillModeOptions(
                followSourceLabel === null
                  ? null
                  : { kind: "repo", label: followSourceLabel },
                props.environment.personal,
              )}
              disabled={props.pending}
              memberReadOnly={props.memberReadOnly}
              pending={false}
              ariaLabel="Changes"
              onChange={props.onMode}
            />
          </dd>
        </dl>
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
          disabled={selectedCount === 0 || props.pending}
          onClick={props.onImport}
        >
          {props.pending ? <MutedAgentSpinner /> : null}
          {selectedCount === 1
            ? "Import 1 skill"
            : `Import ${String(selectedCount)} skills`}
        </Button>
      </DialogFooter>
    </>
  );
}

function ReadSkillForm(props: {
  readonly skill: DroppedSkill;
  readonly environment: SkillsPickEnvironment;
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode;
  readonly memberReadOnly: boolean;
  /** The environment's skill names are read, so whether the name is taken is known. */
  readonly namesRead: boolean;
  /** Why the skill cannot be added under its name; null when it can. */
  readonly nameRefused: string | null;
  readonly pending: boolean;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onMode: (mode: SkillMode) => void;
  readonly onReplace: () => void;
  readonly onCancel: () => void;
  readonly onAdd: () => void;
}): ReactNode {
  const { skill } = props;
  const count = skill.files.length;
  const appliesToLabel = useId();
  const changesLabel = useId();
  const [choosing, setChoosing] = useState(false);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <div className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-foreground/3 py-1 ps-2.5 pe-1">
          <Folder
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 truncate font-mono text-ui-xs">
            {skill.label}
          </span>
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            · {count} {count === 1 ? "file" : "files"}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="ms-auto"
            disabled={props.pending}
            onClick={props.onReplace}
          >
            Replace
          </Button>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3.5">
          <dt className="text-muted-foreground">Name</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            <span className="font-mono wrap-anywhere">{skill.name}</span>
            {props.nameRefused === null ? null : (
              <span className="text-ui-xs text-destructive">
                {props.nameRefused}
              </span>
            )}
          </dd>
          <dt className="text-muted-foreground">Description</dt>
          <dd className="min-w-0 whitespace-pre-line wrap-anywhere">
            {skill.description}
          </dd>
          <dt id={appliesToLabel} className="text-muted-foreground">
            Applies to
          </dt>
          <dd className="min-w-0">
            <AppliesToPopover
              environment={props.environment}
              appliesTo={props.appliesTo}
              appliesNow={null}
              place={{ labelledBy: appliesToLabel }}
              trigger={null}
              open={choosing}
              onOpenChange={setChoosing}
              disabled={props.pending}
              unavailable={null}
              pending={false}
              onApply={(appliesTo) => {
                setChoosing(false);
                props.onAppliesTo(appliesTo);
              }}
            />
          </dd>
          <dt id={changesLabel} className="text-muted-foreground">
            Changes
          </dt>
          <dd className="min-w-0">
            <SkillModeSelect
              value={props.mode}
              options={skillModeOptions(null, props.environment.personal)}
              disabled={props.pending}
              memberReadOnly={props.memberReadOnly}
              pending={false}
              ariaLabel="Changes"
              onChange={props.onMode}
            />
          </dd>
        </dl>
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
          disabled={
            !props.namesRead || props.nameRefused !== null || props.pending
          }
          onClick={props.onAdd}
        >
          {props.pending ? <MutedAgentSpinner /> : null}
          Add
        </Button>
      </DialogFooter>
    </>
  );
}

/** One thing given, by its name, with its files still being read. */
interface Given {
  readonly name: string;
  readonly entry: Promise<DroppedEntry>;
}

/**
 * What was dropped, taken while the drop event runs: the browser answers for
 * its items only then. A folder's files are read afterwards. Text or a link
 * dropped gives nothing.
 */
function droppedEntries(dataTransfer: DataTransfer): Given[] {
  return Array.from(dataTransfer.items).flatMap((item) => {
    if (item.kind !== "file") return [];
    const entry = item.webkitGetAsEntry();
    if (entry !== null && isFolder(entry))
      return [{ name: entry.name, entry: folderEntry(entry) }];
    const file = item.getAsFile();
    return file === null ? [] : [{ name: file.name, entry: fileEntry(file) }];
  });
}

/**
 * What the folder picker gave, as a drop gives it: the chosen folder, its
 * files by their path from it, leaving out what is never part of a skill. The
 * picker names each file from the chosen folder, which comes first. A picker
 * that cannot choose folders, as on some phones, gives files with no folder;
 * they are read as dropped files.
 */
function chosenInFolderPicker(files: FileList | null): Given[] {
  const chosen = Array.from(files ?? []).map((file) => ({
    file,
    segments: file.webkitRelativePath.split("/"),
  }));
  const name = chosen.at(0)?.segments[0] ?? "";
  if (name === "")
    return chosen.map(({ file }) => ({
      name: file.name,
      entry: fileEntry(file),
    }));
  const kept = chosen.filter(
    ({ segments }) => !segments.slice(1).some(isLeftOut),
  );
  return [
    {
      name,
      entry: Promise.all(
        kept.map(async ({ file, segments }): Promise<SkillFolderFile> => ({
          path: segments.slice(1).join("/"),
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      ).then((folderFiles): DroppedEntry => ({
        kind: "folder",
        name,
        files: folderFiles,
      })),
    },
  ];
}

/** What was given, read as a skill; a file that cannot be read makes it not one. */
function readGiven(given: readonly Given[]): Promise<SkillDrop> {
  return Promise.all(given.map((each) => each.entry)).then(readSkillDrop, () =>
    notASkill(given.map((each) => each.name)),
  );
}

async function fileEntry(file: File): Promise<DroppedEntry> {
  return {
    kind: "file",
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

async function folderEntry(
  folder: FileSystemDirectoryEntry,
): Promise<DroppedEntry> {
  return {
    kind: "folder",
    name: folder.name,
    files: await filesIn(folder, ""),
  };
}

/**
 * Every file in `folder`, by its path from the dropped folder. What is never
 * part of a skill is not walked at all, since a `.git` folder can be large.
 */
async function filesIn(
  folder: FileSystemDirectoryEntry,
  prefix: string,
): Promise<SkillFolderFile[]> {
  const entries = await entriesOf(folder.createReader());
  const nested = await Promise.all(
    entries
      .filter((entry) => !isLeftOut(entry.name))
      .map(async (entry): Promise<SkillFolderFile[]> => {
        const path = `${prefix}${entry.name}`;
        if (isFolder(entry)) return filesIn(entry, `${path}/`);
        if (!isFile(entry)) return [];
        const file = await new Promise<File>((resolve, reject) => {
          entry.file(resolve, reject);
        });
        return [{ path, bytes: new Uint8Array(await file.arrayBuffer()) }];
      }),
  );
  return nested.flat();
}

/** A folder hands over its entries a batch at a time, until a batch comes back empty. */
async function entriesOf(
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
  const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
    reader.readEntries(resolve, reject);
  });
  return batch.length === 0 ? [] : [...batch, ...(await entriesOf(reader))];
}

function isFolder(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function useSkillGithub({
  environmentId,
  repoInput,
  scanResult,
  blocked,
  latestRead,
  rescan,
}: {
  readonly environmentId: string;
  readonly repoInput: string;
  readonly scanResult: SkillRepositoryScanAnswer | null;
  readonly blocked: boolean;
  readonly latestRead: { readonly current: number };
  readonly rescan: () => void;
}) {
  const target = useConfigurationEnvironmentId();
  const canEdit = useCanEditConfiguration();
  const mayConnect =
    canEdit &&
    target === environmentId &&
    scanResult?.outcome === "unreadable" &&
    scanResult.canConnect &&
    !blocked;
  const services = useConnectorServices(mayConnect ? target : null);
  const connectRead = useRef<number | null>(null);
  const github = useGithubConnect(services, mayConnect, repoInput, () => {
    if (connectRead.current === latestRead.current) rescan();
  });
  const handleConnectGithub =
    mayConnect && (github.row || github.busy)
      ? () => {
          if (github.busy) return;
          connectRead.current = latestRead.current;
          github.connect();
        }
      : null;

  return { github, handleConnectGithub };
}
