import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
} from "@/components/settings/environment/configuration-source";
import { GithubFeedback } from "@/components/settings/environment/github-connector-row";
import { useGithubConnect } from "@/hooks/environment/use-github-connect";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Folder, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  useSkillListQuery,
  useSkillRepositoriesQuery,
  useSkillsOfRepository,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  useSkillAdd,
  useSkillRepositoryFollow,
  useSkillRepositoryImport,
  useSkillRepositoryScan,
  type SkillAdd,
  type SkillRepositoryFollowInput,
  type SkillRepositoryImportInput,
} from "@/hooks/skill-store/use-skill-store-writes";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { readErrorMessage } from "@/lib/read-error-message";
import {
  newSkillAppliesTo,
  reachesBot,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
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
  type NewSkillsMode,
  type SkillList,
  type SkillMode,
  type SkillRepository,
  type SkillRepositoryEmpty,
  type SkillRepositoryFound,
  type SkillRepositoryScanAnswer,
} from "@/lib/skill-store/skill-store-answers";
import { SkillRepositoryUnreadableError } from "@/lib/skill-store/skill-store-call";
import {
  NAME_ALREADY_HERE,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import {
  AddSkillFooter,
  FilledButtonSpinner,
  GivenLine,
} from "./add-skill-parts";
import { NewSkillAppliesTo } from "./applies-to-panel";
import {
  EmptyRepositoryForm,
  FoundRepositoryForm,
  type AddRefusal,
  type FollowChoice,
} from "./found-repository-form";
import {
  NAME_IS_TRAYCERS,
  notASkillLine,
  skillModeOptions,
} from "./skill-dialog-words";
import { SkillModeSelect } from "./skill-mode-select";
import { followedRepositoryName, isFollowed } from "./skill-repository";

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

/** The list for a skill in use, Activity for one that is a pull request, and Settings for a repository that brought none yet. */
type AddedShownOn = "skills" | "activity" | "settings";

/**
 * Add skill: a skill folder, a .zip or a SKILL.md dropped or chosen, or the
 * skills of a GitHub repository, followed or imported.
 */
export function AddSkillDialog(props: {
  readonly environment: SkillsPickEnvironment;
  /** The bot whose table it was opened from, which a skill starts on; null from anywhere else. */
  readonly bot: BotPlace | null;
  /**
   * A repository imported already, as a link or `owner/repo`, which the dialog
   * looks up at once to import more of; null to start with nothing given.
   */
  readonly repository: string | null;
  /** What was added shows on this tab. */
  readonly onAdded: (shownOn: AddedShownOn) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { environment, bot } = props;
  const { environmentId } = environment;
  const [drop, setDrop] = useState<SkillDrop | null>(null);
  // Kept while a skill given is replaced by another.
  const [appliesTo, setAppliesTo] = useState(() => newSkillAppliesTo(bot));
  // What was given last: a slower file read or repository scan started before
  // a later action is dropped when it ends.
  const latestReadRef = useRef(0);
  const list = useSkillListQuery(environmentId).data ?? null;
  const repositoriesRead = useSkillRepositoriesQuery(environmentId);
  const repositories = repositoriesRead.data ?? [];
  const settings = settingsOf(list, environment);
  const { reviewer, newSkillsMode } = settings;
  const writes = useAddWrites({
    environmentId,
    onAdded: props.onAdded,
    onClose: props.onClose,
  });
  const { busy } = writes;
  const search = useRepositorySearch({
    environmentId,
    startsAt: props.repository,
    latestReadRef,
  });
  const { github, handleConnectGithub } = useSkillGithub({
    environmentId,
    repoInput: search.link,
    scanResult: search.result,
    blocked: busy || search.searching || drop !== null,
    latestRead: latestReadRef,
    rescan: search.find,
  });

  const show = (reading: Promise<SkillDrop>): void => {
    latestReadRef.current += 1;
    const read = latestReadRef.current;
    void reading.then((next) => {
      if (read !== latestReadRef.current) return;
      search.clear();
      setDrop(next);
    });
  };

  const skill = drop?.kind === "skill" ? drop : null;
  const found = repositoryToAdd(search.result, reviewer);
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
        {skill === null ? null : (
          <ReadSkillForm
            skill={skill}
            environment={environment}
            list={list}
            repositories={repositories}
            repositoriesUnread={repositoriesRead.isError}
            appliesTo={appliesTo}
            reviewer={reviewer}
            newSkillsMode={newSkillsMode}
            pending={busy}
            refusal={writes.refusal}
            onAppliesTo={setAppliesTo}
            onReplace={() => {
              latestReadRef.current += 1;
              setDrop(null);
              writes.forgetRefusal();
            }}
            onCancel={props.onClose}
            onAdd={(mode, becomesPullRequest) =>
              writes.addSkill({
                skill,
                appliesTo,
                mode: reviewer ? mode : null,
                becomesPullRequest,
                missedBot: missedBot(bot, appliesTo),
              })
            }
          />
        )}
        {found === null ? null : (
          <RepositoryForm
            found={found}
            environment={environment}
            bot={bot}
            list={list}
            settings={settings}
            repositories={repositories}
            importsMore={search.link === props.repository}
            writes={writes}
            onChangeSource={() => {
              search.clear();
              writes.forgetRefusal();
            }}
            onCancel={props.onClose}
          />
        )}
        {skill === null && found === null ? (
          <div className="flex flex-col gap-4 px-5 py-4">
            <DropArea notASkill={drop?.label ?? null} onRead={show} />
            <div className="flex items-center gap-3 text-ui-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border/60" />
              <span>or</span>
              <div className="h-px flex-1 bg-border/60" />
            </div>
            <RepositoryInputSection
              value={search.link}
              scanning={search.searching}
              scanResult={search.result}
              scanError={search.error}
              personal={environment.personal}
              onChange={search.setLink}
              onSubmit={search.find}
              githubBusy={github.busy}
              onConnectGithub={handleConnectGithub}
            />
          </div>
        ) : null}
        <GithubFeedback connection={github} relink={null} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * What was found, once there is something to do with it. A repository without
 * skills can only be followed, which an admin does, and only a branch gets some.
 */
function repositoryToAdd(
  result: SkillRepositoryScanAnswer | null,
  reviewer: boolean,
): SkillRepositoryFound | SkillRepositoryEmpty | null {
  if (result?.outcome === "ok") return result;
  return result?.outcome === "empty" &&
    result.source.refKind === "branch" &&
    reviewer
    ? result
    : null;
}

/** The bot, if what is added so does not reach it; null if it does, or outside a bot's table. */
function missedBot(
  bot: BotPlace | null,
  appliesTo: AppliesTo,
): BotPlace | null {
  return bot === null || reachesBot(appliesTo, bot) ? null : bot;
}

/** The form for the repository found, by whether it has skills. */
function RepositoryForm(props: {
  readonly found: SkillRepositoryFound | SkillRepositoryEmpty;
  readonly environment: SkillsPickEnvironment;
  readonly bot: BotPlace | null;
  /** Null until read. */
  readonly list: SkillList | null;
  readonly settings: AddSettings;
  readonly repositories: readonly SkillRepository[];
  readonly importsMore: boolean;
  readonly writes: AddWrites;
  readonly onChangeSource: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const { found, bot, list, settings, repositories, writes } = props;
  const { source } = found;
  const shared = {
    environment: props.environment,
    starts: settings,
    // Once followed, the repository is itself in the list.
    followedAlready: !writes.following && isFollowed(source, repositories),
    pending: writes.busy,
    refusal: writes.refusal,
    onChangeSource: props.onChangeSource,
    onCancel: props.onCancel,
    onFollow: (choice: FollowChoice) =>
      writes.followRepository({
        source,
        name: followedRepositoryName(repositories, source),
        bringsSkills: found.outcome === "ok",
        ...choice,
      }),
  };
  return found.outcome === "empty" ? (
    <EmptyRepositoryForm
      {...shared}
      found={found}
      newSkillsGoElsewhere={list === null || list.newSkillsIn !== null}
    />
  ) : (
    <FoundRepositoryForm
      {...shared}
      found={found}
      bot={bot}
      reviewer={settings.reviewer}
      importsMore={props.importsMore}
      onForgetRefusal={writes.forgetRefusal}
      onImport={(choice) =>
        writes.importSkills({
          source,
          missedBot: missedBot(bot, choice.appliesTo),
          ...choice,
        })
      }
    />
  );
}

interface AddWrites {
  readonly busy: boolean;
  readonly following: boolean;
  readonly refusal: AddRefusal | null;
  readonly forgetRefusal: () => void;
  readonly addSkill: (upload: SkillAdd) => void;
  readonly importSkills: (input: SkillRepositoryImportInput) => void;
  readonly followRepository: (input: SkillRepositoryFollowInput) => void;
}

/**
 * The three ways a skill is added. Each ends once the list is read again, so
 * that a new row's tint starts as the row shows, and then closes the dialog. A
 * write that failed leaves it open, with the reason until the next one.
 */
function useAddWrites(props: {
  readonly environmentId: string;
  readonly onAdded: (shownOn: AddedShownOn) => void;
  readonly onClose: () => void;
}): AddWrites {
  const { environmentId } = props;
  const mark = useJustAddedSkillStore((state) => state.mark);
  const skillsOfRepository = useSkillsOfRepository(environmentId);
  const [refusal, setRefusal] = useState<AddRefusal | null>(null);
  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  // A write can outlast the dialog, when something else takes the person off the page.
  const showFailure = (error: Error, said: string, follow: boolean): void => {
    if (!isMountedRef.current) {
      toastFromAuthError(error, said);
      return;
    }
    const words = refusalWords(error, said);
    setRefusal(words === null ? null : { words, follow });
  };
  const add = useSkillAdd(environmentId, (error, said) =>
    showFailure(error, said, false),
  );
  const repoImport = useSkillRepositoryImport(environmentId, (error, said) =>
    showFailure(error, said, false),
  );
  const follow = useSkillRepositoryFollow(environmentId, (error, said) =>
    showFailure(error, said, true),
  );
  const forgetRefusal = (): void => setRefusal(null);
  const showAdded = (skillIds: readonly string[]): void => {
    mark(skillIds);
    props.onAdded("skills");
  };
  return {
    busy: add.isPending || repoImport.isPending || follow.isPending,
    following: follow.isPending,
    refusal,
    forgetRefusal,
    addSkill: (upload) => {
      forgetRefusal();
      add.mutate(upload, {
        onSettled: (result) => {
          if (result?.kind !== "written") return;
          const { answer } = result;
          if (answer.outcome === "live" || answer.outcome === "live_here")
            showAdded([answer.skillId]);
          else if (answer.outcome === "raised") props.onAdded("activity");
          props.onClose();
        },
      });
    },
    importSkills: (input) => {
      forgetRefusal();
      repoImport.mutate(input, {
        onSettled: (result) => {
          if (result === undefined) return;
          const inUse = result.skills.filter(({ status }) => status === "live");
          if (inUse.length > 0) showAdded(inUse.map(({ skillId }) => skillId));
          props.onClose();
        },
      });
    },
    followRepository: (input) => {
      forgetRefusal();
      follow.mutate(input, {
        onSettled: (result) => {
          if (result === undefined) return;
          const { sourceId } = result;
          if (input.bringsSkills)
            showAdded(sourceId === null ? [] : skillsOfRepository(sourceId));
          else props.onAdded("settings");
          props.onClose();
        },
      });
    },
  };
}

/** What failed and why, as the dialog shows it; null where nobody is left to tell. */
function refusalWords(error: Error, said: string): string | null {
  const reported = reportedSaveFailure(error, said);
  if (reported === null) return null;
  const cause = readErrorMessage(reported);
  return cause === null || cause === said ? said : `${said} ${cause}`;
}

/** The repository a link names, looked up when asked, and at once for the one the dialog `startsAt`. */
function useRepositorySearch(props: {
  readonly environmentId: string;
  readonly startsAt: string | null;
  readonly latestReadRef: RefObject<number>;
}): {
  readonly link: string;
  readonly setLink: (link: string) => void;
  readonly searching: boolean;
  readonly result: SkillRepositoryScanAnswer | null;
  readonly error: string | null;
  readonly find: () => void;
  /** Drops what was found, or is still being looked up; the link stays. */
  readonly clear: () => void;
} {
  const { startsAt, latestReadRef } = props;
  const [link, setLink] = useState(startsAt ?? "");
  const [result, setResult] = useState<SkillRepositoryScanAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scan = useSkillRepositoryScan(props.environmentId);

  const clear = (): void => {
    latestReadRef.current += 1;
    setResult(null);
    setError(null);
  };
  const lookUp = (repository: string): void => {
    latestReadRef.current += 1;
    const read = latestReadRef.current;
    scan.mutate(repository, {
      onSuccess: (answer) => {
        if (read === latestReadRef.current) setResult(answer);
      },
      onError: (failure) => {
        if (read !== latestReadRef.current) return;
        setResult(null);
        setError(
          failure instanceof SkillRepositoryUnreadableError
            ? failure.message
            : "Couldn't read this repository. Try again in a moment.",
        );
      },
    });
  };
  const find = (): void => {
    const repository = link.trim();
    if (repository.length === 0 || scan.isPending) return;
    setError(null);
    lookUp(repository);
  };
  const lookUpAtStart = useEffectEvent(() => {
    if (startsAt !== null) lookUp(startsAt);
  });
  useEffect(() => {
    lookUpAtStart();
  }, []);

  return {
    link,
    setLink: (next) => {
      setLink(next);
      clear();
    },
    searching: scan.isPending,
    result,
    error,
    find,
    clear,
  };
}

/** Whose environment it is and how skills start in it. */
type AddSettings = Pick<
  SkillList,
  "reviewer" | "newSkillsMode" | "followedSkillsPropose"
>;

/** The environment's settings: as a new one has them, until its list is read. */
function settingsOf(
  list: SkillList | null,
  environment: SkillsPickEnvironment,
): AddSettings {
  return (
    list ?? {
      reviewer: environment.personal,
      newSkillsMode: "self_evolving",
      followedSkillsPropose: false,
    }
  );
}

/** Why a skill cannot be added under `name`; null when it can. `list` is null until read. */
function whyNameRefused(name: string, list: SkillList | null): string | null {
  if (name.startsWith("traycer-")) return NAME_IS_TRAYCERS;
  return list?.skills.some((skill) => skillName(skill) === name) === true
    ? NAME_ALREADY_HERE
    : null;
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
  const input = useRef<HTMLInputElement>(null);
  const { scanning } = props;
  const hasError =
    props.scanError !== null ||
    (props.scanResult !== null && props.scanResult.outcome !== "ok");
  // The field is off while it is searched, which takes the keyboard from it. On
  // a touch screen giving it back would open the keyboard over the reason.
  useEffect(() => {
    if (hasError && !scanning && !isCoarsePointer()) input.current?.focus();
  }, [hasError, scanning]);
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
          ref={input}
          id={inputId}
          type="text"
          value={props.value}
          disabled={scanning}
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
          disabled={props.value.trim().length === 0 || scanning}
        >
          {scanning ? <FilledButtonSpinner /> : null}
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
            {props.githubBusy ? <FilledButtonSpinner /> : null}
            Connect GitHub
          </Button>
        ) : null}
      </div>
    );
  }
  if (result.outcome === "empty" && result.unreadable.length > 0)
    return (
      <div
        role="alert"
        className="flex max-h-[30dvh] flex-col gap-1 overflow-y-auto text-ui-xs text-destructive"
      >
        {result.unreadable.map(({ file, message: why }) => (
          <p key={file} className="wrap-anywhere">
            {why}
          </p>
        ))}
      </div>
    );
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

/**
 * The skill read from what was given. Where new skills are created in a
 * repository, adding it opens a pull request there instead.
 */
function ReadSkillForm(props: {
  readonly skill: DroppedSkill;
  readonly environment: SkillsPickEnvironment;
  /**
   * The environment's skills and its setting for new ones; null until read.
   * Adding waits for it, as the store does not refuse a name already in use,
   * and for the name of the repository a pull request would go to.
   */
  readonly list: SkillList | null;
  readonly repositories: readonly SkillRepository[];
  readonly repositoriesUnread: boolean;
  readonly appliesTo: AppliesTo;
  readonly reviewer: boolean;
  readonly newSkillsMode: NewSkillsMode;
  readonly pending: boolean;
  readonly refusal: AddRefusal | null;
  readonly onAppliesTo: (appliesTo: AppliesTo) => void;
  readonly onReplace: () => void;
  readonly onCancel: () => void;
  readonly onAdd: (mode: SkillMode, becomesPullRequest: boolean) => void;
}): ReactNode {
  const { skill, list, pending } = props;
  const count = skill.files.length;
  const appliesToLabel = useId();
  // What the reviewer set for this skill; null while it starts as new skills here do.
  const [pickedMode, setPickedMode] = useState<SkillMode | null>(null);
  const mode = pickedMode ?? props.newSkillsMode;
  const proposes = list !== null && list.newSkillsIn !== null;
  const repository =
    props.repositories.find(
      ({ sourceId }) => sourceId === list?.newSkillsIn?.sourceId,
    ) ?? null;
  // Once added, the skill is itself in the list.
  const nameRefused = pending ? null : whyNameRefused(skill.name, list);
  return (
    <>
      <div className="flex min-w-0 flex-col gap-4 px-5 py-4">
        <GivenLine
          icon={Folder}
          label={skill.label}
          detail={
            <span className="shrink-0 text-ui-xs text-muted-foreground">
              · {count} {count === 1 ? "file" : "files"}
            </span>
          }
          action="Replace"
          disabled={pending}
          onAction={props.onReplace}
        />
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3.5">
          <dt className="text-muted-foreground">Name</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            <span className="font-mono wrap-anywhere">{skill.name}</span>
            {nameRefused === null ? null : (
              <span className="text-ui-xs text-destructive">{nameRefused}</span>
            )}
          </dd>
          <dt className="text-muted-foreground">Description</dt>
          <dd className="min-w-0 whitespace-pre-line wrap-anywhere">
            {skill.description}
          </dd>
          <dt id={appliesToLabel} className="text-muted-foreground">
            Applies to
          </dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-2">
            <NewSkillAppliesTo
              environment={props.environment}
              labelledBy={appliesToLabel}
              appliesTo={props.appliesTo}
              disabled={pending}
              onApply={props.onAppliesTo}
            />
            {proposes ? null : (
              <SkillModeSelect
                value={mode}
                options={skillModeOptions(null, props.environment.personal)}
                disabled={pending}
                memberReadOnly={!props.reviewer}
                pending={false}
                ariaLabel="Skill setting"
                onChange={setPickedMode}
              />
            )}
          </dd>
        </dl>
        {proposes ? (
          <PullRequestLine
            repository={repository}
            repositories={props.repositories}
            unread={props.repositoriesUnread}
          />
        ) : null}
      </div>
      <AddSkillFooter
        refusal={props.refusal?.words ?? null}
        label={proposes ? "Open pull request" : "Add"}
        ready={
          list !== null &&
          nameRefused === null &&
          (!proposes || repository !== null)
        }
        pending={pending}
        onCancel={props.onCancel}
        onSubmit={() => props.onAdd(mode, proposes)}
      />
    </>
  );
}

/** Where the pull request goes, or why that is not known, which keeps "Open pull request" off. */
function PullRequestLine(props: {
  readonly repository: SkillRepository | null;
  readonly repositories: readonly SkillRepository[];
  readonly unread: boolean;
}): ReactNode {
  const { repository } = props;
  if (repository !== null)
    return (
      <p className="text-muted-foreground wrap-anywhere">
        Becomes a pull request in{" "}
        {followedRepositoryName(props.repositories, repository)}
        {repository.isPublic === true ? ", which is public" : ""}.
      </p>
    );
  return props.unread ? (
    <p role="alert" className="text-ui-xs text-destructive">
      Couldn't read which repository it goes to. Close this and try again.
    </p>
  ) : null;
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
          github.connect(null);
        }
      : null;

  return { github, handleConnectGithub };
}
