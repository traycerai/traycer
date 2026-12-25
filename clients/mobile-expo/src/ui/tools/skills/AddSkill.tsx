import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  NAME_IS_TRAYCERS,
  notASkillLine,
  skillModeOptions,
} from "@/components/settings/skill-store/skill-dialog-words";
import {
  followedRepositoryName,
  isFollowed,
} from "@/components/settings/skill-store/skill-repository";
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
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { reportedSaveFailure } from "@/lib/environment/settings-save-follow";
import { readErrorMessage } from "@/lib/read-error-message";
import {
  newSkillAppliesTo,
  reachesBot,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { DroppedSkill, SkillDrop } from "@/lib/skill-store/skill-drop";
import {
  skillName,
  type SkillList,
  type SkillMode,
  type SkillRepository,
  type SkillRepositoryScanAnswer,
} from "@/lib/skill-store/skill-store-answers";
import { SkillRepositoryUnreadableError } from "@/lib/skill-store/skill-store-call";
import {
  NAME_ALREADY_HERE,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import {
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Row,
} from "../../settings/controls";
import { useSettings } from "../../settings/frame";
import {
  EmptyRepository,
  FoundRepository,
  type Refusal,
} from "./FoundRepository";
import { NewAppliesTo } from "./NewAppliesTo";
import { chooseSkillFile, chooseSkillFolder } from "./given";
import { OptionRow } from "./Options";
import type { AddSettings } from "./repository-choices";
import { useSkillEnvironment, useSkillPages } from "./scope";

/** Where what was added shows: the list, Activity for a pull request, Settings for a repository with no skills yet. */
export type AddedShownOn = "skills" | "activity" | "settings";

/**
 * Add skill: a `.zip`, a `SKILL.md` or a skill folder, or the skills of a
 * GitHub repository, followed or imported. `repository` is looked up at once,
 * to import more of it. `bot` is the one whose list it was opened from.
 */
export function AddSkill({
  repository,
  bot,
  onAdded,
}: {
  repository: string | null;
  bot: BotPlace | null;
  onAdded: ((shownOn: AddedShownOn) => void) | null;
}) {
  const environment = useSkillEnvironment();
  const { environmentId } = environment;
  const [given, setGiven] = useState<SkillDrop | null>(null);
  // Kept while a skill given is replaced by another.
  const [appliesTo, setAppliesTo] = useState(() => newSkillAppliesTo(bot));
  const list = useSkillListQuery(environmentId).data ?? null;
  const repositoriesRead = useSkillRepositoriesQuery(environmentId);
  const repositories = repositoriesRead.data ?? [];
  const settings: AddSettings = list ?? {
    reviewer: environment.personal,
    newSkillsMode: "self_evolving",
    followedSkillsPropose: false,
  };
  const writes = useAddWrites(environmentId, onAdded);
  const search = useRepositorySearch(environmentId, repository);
  const { result } = search;
  const choose = (reading: Promise<SkillDrop | null>) => {
    void search.latest(reading).then((next) => {
      if (next === null) return;
      search.clear();
      setGiven(next);
    });
  };
  const missedBot = (to: AppliesTo) =>
    bot === null || reachesBot(to, bot) ? null : bot;

  if (given?.kind === "skill")
    return (
      <SkillForm
        skill={given}
        list={list}
        settings={settings}
        repositories={repositories}
        repositoriesUnread={repositoriesRead.isError}
        appliesTo={appliesTo}
        busy={writes.busy}
        refusal={writes.refusal?.words ?? null}
        onAppliesTo={setAppliesTo}
        onReplace={() => {
          search.clear();
          setGiven(null);
          writes.forgetRefusal();
        }}
        onAdd={(mode, becomesPullRequest) =>
          writes.addSkill({
            skill: given,
            appliesTo,
            mode: settings.reviewer ? mode : null,
            becomesPullRequest,
            missedBot: missedBot(appliesTo),
          })
        }
      />
    );
  if (
    result?.outcome === "ok" ||
    // One without skills can only be followed, which an admin does, and only a
    // branch gets some.
    (result?.outcome === "empty" &&
      result.source.refKind === "branch" &&
      settings.reviewer)
  ) {
    const { source } = result;
    const shared = {
      settings,
      // Once followed, the repository is itself in the list.
      followedAlready: !writes.following && isFollowed(source, repositories),
      busy: writes.busy,
      refusal: writes.refusal,
      onChange: () => {
        search.clear();
        writes.forgetRefusal();
      },
      onFollow: (
        choice: Pick<
          SkillRepositoryFollowInput,
          "appliesTo" | "setting" | "newSkillsHere"
        >,
      ) =>
        writes.followRepository({
          source,
          name: followedRepositoryName(repositories, source),
          bringsSkills: result.outcome === "ok",
          ...choice,
        }),
    };
    return result.outcome === "empty" ? (
      <EmptyRepository
        {...shared}
        found={result}
        newSkillsGoElsewhere={list === null || list.newSkillsIn !== null}
      />
    ) : (
      <FoundRepository
        {...shared}
        found={result}
        bot={bot}
        importsMore={search.link === repository}
        onForgetRefusal={writes.forgetRefusal}
        onImport={(choice) =>
          writes.importSkills({
            source,
            missedBot: missedBot(choice.appliesTo),
            ...choice,
          })
        }
      />
    );
  }
  return (
    <Page>
      <Group
        footer={
          given?.kind === "not-a-skill"
            ? notASkillLine(given.label)
            : "A skill folder, a .zip or a SKILL.md."
        }
      >
        <Row
          label="Choose file"
          symbol="doc"
          chevron={false}
          onPress={() => choose(chooseSkillFile())}
        />
        <Row
          label="Choose folder"
          symbol="folder"
          chevron={false}
          onPress={() => choose(chooseSkillFolder())}
        />
      </Group>
      <Group
        title="From a repository"
        footer="owner/repo, or a link to a repository or a folder in it."
      >
        <Field
          label="Repository"
          placeholder="owner/repo"
          keyboard="url"
          value={search.link}
          disabled={search.searching}
          onChange={search.setLink}
          onSubmit={search.find}
        />
      </Group>
      <ScanAnswer error={search.error} result={result} />
      <MainButton
        label="Find skills"
        busy={search.searching}
        disabled={search.link.trim().length === 0}
        onPress={search.find}
      />
    </Page>
  );
}

function scanMessage(result: SkillRepositoryScanAnswer): string | null {
  switch (result.outcome) {
    case "ok":
      return null;
    case "unsupported_host":
      return "Only GitHub repositories are supported right now.";
    case "invalid_input":
      return "Enter owner/repo or a GitHub link to a repository or folder.";
    case "unreadable":
      return "Traycer can't see this repository.";
    case "empty":
      return result.unreadable.length > 0
        ? result.unreadable.map(({ message }) => message).join("\n")
        : "No skills found here. A skill folder needs a SKILL.md with a name and a description.";
  }
}

/** Why a repository was not found, with the way to connect a private one. */
function ScanAnswer({
  error,
  result,
}: {
  error: string | null;
  result: SkillRepositoryScanAnswer | null;
}) {
  const { personal } = useSkillEnvironment();
  const { open } = useSettings();
  const message = error ?? (result === null ? null : scanMessage(result));
  if (message === null) return null;
  if (error !== null || result?.outcome !== "unreadable")
    return <Note>{message}</Note>;
  return result.canConnect ? (
    <Group footer="Once GitHub is connected, find the skills again.">
      <Row
        label={message}
        detail="If it is private, connect it."
        symbol="exclamationmark.triangle"
      />
      <Row label="Connect GitHub" onPress={() => open("mcp-servers", null)} />
    </Group>
  ) : (
    <Note>
      {personal
        ? message
        : `${message} If it is private, ask an admin to connect it.`}
    </Note>
  );
}

/** The repository a link names, looked up when asked. */
function useRepositorySearch(environmentId: string, startsAt: string | null) {
  // What was given last: a slower file read or scan begun before it is dropped.
  const turn = useRef(0);
  const [link, setLinkText] = useState(startsAt ?? "");
  const [result, setResult] = useState<SkillRepositoryScanAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scan = useSkillRepositoryScan(environmentId);
  const clear = () => {
    turn.current += 1;
    setResult(null);
    setError(null);
  };
  const lookUp = (repository: string) => {
    turn.current += 1;
    const mine = turn.current;
    scan.mutate(repository, {
      onSuccess: (answer) => {
        if (mine === turn.current) setResult(answer);
      },
      onError: (failure) => {
        if (mine !== turn.current) return;
        setResult(null);
        setError(
          failure instanceof SkillRepositoryUnreadableError
            ? failure.message
            : "Couldn't read this repository. Try again in a moment.",
        );
      },
    });
  };
  const lookUpAtStart = useEffectEvent(() => {
    if (startsAt !== null) lookUp(startsAt);
  });
  useEffect(() => {
    lookUpAtStart();
  }, []);
  return {
    link,
    setLink: (next: string) => {
      setLinkText(next);
      clear();
    },
    searching: scan.isPending,
    result,
    error,
    find: () => {
      const repository = link.trim();
      if (repository.length === 0 || scan.isPending) return;
      setError(null);
      lookUp(repository);
    },
    clear,
    /** `reading`'s answer, or null once something else was given meanwhile. */
    latest: async <T,>(reading: Promise<T>): Promise<T | null> => {
      turn.current += 1;
      const mine = turn.current;
      const answer = await reading;
      return mine === turn.current ? answer : null;
    },
  };
}

/** What failed and why; null where nobody is left to tell. */
function refusalWords(error: Error, said: string): string | null {
  const reported = reportedSaveFailure(error, said);
  if (reported === null) return null;
  const cause = readErrorMessage(reported);
  return cause === null || cause === said ? said : `${said} ${cause}`;
}

/**
 * The three ways a skill is added. Each leaves the page once the list is read
 * again. One that failed stays, with the reason until the next.
 */
function useAddWrites(
  environmentId: string,
  onAdded: ((shownOn: AddedShownOn) => void) | null,
) {
  const { back } = useSkillPages();
  const mark = useJustAddedSkillStore((state) => state.mark);
  const skillsOfRepository = useSkillsOfRepository(environmentId);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const show = (error: Error, said: string, follow: boolean) => {
    if (!mounted.current) {
      toastFromAuthError(error, said);
      return;
    }
    const words = refusalWords(error, said);
    setRefusal(words === null ? null : { words, follow });
  };
  const add = useSkillAdd(environmentId, (error, said) =>
    show(error, said, false),
  );
  const bring = useSkillRepositoryImport(environmentId, (error, said) =>
    show(error, said, false),
  );
  const follow = useSkillRepositoryFollow(environmentId, (error, said) =>
    show(error, said, true),
  );
  const forgetRefusal = useCallback(() => setRefusal(null), []);
  const leave = (shownOn: AddedShownOn | null) => {
    back();
    if (shownOn !== null) onAdded?.(shownOn);
  };
  const showAdded = (skillIds: readonly string[]) => {
    mark(skillIds);
    leave("skills");
  };
  return {
    busy: add.isPending || bring.isPending || follow.isPending,
    following: follow.isPending,
    refusal,
    forgetRefusal,
    addSkill: (input: SkillAdd) => {
      forgetRefusal();
      add.mutate(input, {
        onSettled: (result) => {
          if (result?.kind !== "written") return;
          const { answer } = result;
          if (answer.outcome === "live" || answer.outcome === "live_here")
            showAdded([answer.skillId]);
          else leave(answer.outcome === "raised" ? "activity" : null);
        },
      });
    },
    importSkills: (input: SkillRepositoryImportInput) => {
      forgetRefusal();
      bring.mutate(input, {
        onSettled: (result) => {
          if (result === undefined) return;
          const live = result.skills.filter(({ status }) => status === "live");
          if (live.length > 0) showAdded(live.map(({ skillId }) => skillId));
          else leave(null);
        },
      });
    },
    followRepository: (input: SkillRepositoryFollowInput) => {
      forgetRefusal();
      follow.mutate(input, {
        onSettled: (result) => {
          if (result === undefined) return;
          const { sourceId } = result;
          if (input.bringsSkills)
            showAdded(sourceId === null ? [] : skillsOfRepository(sourceId));
          else leave("settings");
        },
      });
    },
  };
}

/** Why a skill cannot be added under `name`; null when it can. */
function whyNameRefused(name: string, list: SkillList | null): string | null {
  if (name.startsWith("traycer-")) return NAME_IS_TRAYCERS;
  return list?.skills.some((skill) => skillName(skill) === name)
    ? NAME_ALREADY_HERE
    : null;
}

/**
 * The skill read from what was given. Where new skills are created in a
 * repository, adding it opens a pull request there instead.
 */
function SkillForm({
  skill,
  list,
  settings,
  repositories,
  repositoriesUnread,
  appliesTo,
  busy,
  refusal,
  onAppliesTo,
  onReplace,
  onAdd,
}: {
  skill: DroppedSkill;
  /**
   * Null until read. Adding waits for it: the store does not refuse a name
   * already in use.
   */
  list: SkillList | null;
  settings: AddSettings;
  repositories: readonly SkillRepository[];
  repositoriesUnread: boolean;
  appliesTo: AppliesTo;
  busy: boolean;
  refusal: string | null;
  onAppliesTo: (appliesTo: AppliesTo) => void;
  onReplace: () => void;
  onAdd: (mode: SkillMode, becomesPullRequest: boolean) => void;
}) {
  const { personal } = useSkillEnvironment();
  const [picked, setPicked] = useState<SkillMode | null>(null);
  const mode = picked ?? settings.newSkillsMode;
  const newSkillsIn = list?.newSkillsIn ?? null;
  const proposes = newSkillsIn !== null;
  const repository =
    repositories.find(({ sourceId }) => sourceId === newSkillsIn?.sourceId) ??
    null;
  // Once added, the skill is itself in the list.
  const nameRefused = busy ? null : whyNameRefused(skill.name, list);
  const count = skill.files.length;
  const goesTo = !proposes
    ? null
    : repository !== null
      ? `Becomes a pull request in ${followedRepositoryName(repositories, repository)}${repository.isPublic === true ? ", which is public" : ""}.`
      : repositoriesUnread
        ? "Couldn't read which repository it goes to. Close this and try again."
        : null;
  return (
    <Page>
      <Group>
        <Row
          label={skill.label}
          detail={count === 1 ? "1 file" : `${count} files`}
          symbol="folder"
        />
        <Row
          label="Replace"
          chevron={false}
          disabled={busy}
          onPress={onReplace}
        />
      </Group>
      <Group footer={nameRefused}>
        <Row label={skill.name} detail={skill.description} />
      </Group>
      <Group footer={goesTo}>
        <NewAppliesTo
          appliesTo={appliesTo}
          disabled={busy}
          onApply={onAppliesTo}
        />
        {!proposes && (
          <OptionRow
            label="Agents' changes"
            options={skillModeOptions(null, personal)}
            value={mode}
            busy={false}
            disabled={busy || !settings.reviewer}
            onChange={setPicked}
          />
        )}
      </Group>
      {refusal !== null && <Note>{refusal}</Note>}
      <MainButton
        label={proposes ? "Open pull request" : "Add"}
        busy={busy}
        disabled={
          list === null ||
          nameRefused !== null ||
          (proposes && repository === null)
        }
        onPress={() => onAdd(mode, proposes)}
      />
    </Page>
  );
}
