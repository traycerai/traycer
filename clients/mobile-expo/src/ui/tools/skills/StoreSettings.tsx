import { useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { skillRepositoriesReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import {
  LOCK_TOOLTIP_MEMBER,
  NEW_FOLLOWED_SKILL_OPTIONS,
} from "@/components/settings/skill-store/skill-dialog-words";
import {
  followedRepositoryName,
  repositoryName,
  takesPullRequests,
} from "@/components/settings/skill-store/skill-repository";
import {
  useLaterTraycerSkillsChange,
  useNewSkillsChange,
  useSkillsSwitch,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import { useSkillRepositoriesQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import {
  NewSkillsFolderRefusedError,
  type NewSkillsChange,
} from "@/lib/skill-store/skill-store-call";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import {
  Choice,
  Field,
  Group,
  MainButton,
  Note,
  Page,
  Row,
  Toggle,
} from "../../settings/controls";
import { useKeptFresh, useSkillLists, type ReadList } from "./lists";
import { OptionRow } from "./Options";
import { Repositories } from "./Repositories";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { useOpenListed } from "./SkillPage";
import { ListsStatus, ReadFailed, Spinner } from "./status";

const { definitions } = SKILLS;

function Busy() {
  const { colors } = useAppearance();
  return <ActivityIndicator color={colors.muted} />;
}

/** Whether the environment uses skills, how new ones start, and where they come from. */
export function StoreSettings() {
  useKeptFresh();
  const { environmentId, name } = useSkillEnvironment();
  const lists = useSkillLists();
  const repositories = useSkillRepositoriesQuery(environmentId);
  const { read } = lists;
  const held = repositories.data ?? null;
  const reread = () => Promise.all([lists.reread(), repositories.refetch()]);
  return (
    <Page refresh={reread}>
      <ListsStatus lists={lists} found={lists.read !== null} />
      {read !== null && lists.status !== "failed" && repositories.isError && (
        <ReadFailed
          message={skillRepositoriesReadFailed(name)}
          retry={() => void repositories.refetch({ cancelRefetch: false })}
        />
      )}
      {read !== null &&
        (repositories.isFetched ? (
          <Settings read={read} repositories={held} />
        ) : (
          <Spinner label="Loading skill settings" />
        ))}
    </Page>
  );
}

function Settings({
  read,
  repositories,
}: {
  read: ReadList;
  /** Null while they cannot be read. The rest stays. */
  repositories: readonly SkillRepository[] | null;
}) {
  const { environmentId } = useSkillEnvironment();
  const { list } = read;
  const turn = useSkillsSwitch(environmentId);
  return (
    <>
      <Group footer={list.reviewer ? null : LOCK_TOOLTIP_MEMBER}>
        <Toggle
          label={definitions.skillsOn.label}
          detail={definitions.skillsOn.description ?? undefined}
          value={turn.isPending ? turn.variables : list.skillsOn}
          disabled={!list.reviewer}
          accessory={turn.isPending ? <Busy /> : undefined}
          onChange={(on) => turn.mutate(on)}
        />
      </Group>
      <View
        pointerEvents={list.skillsOn ? "auto" : "none"}
        accessibilityElementsHidden={!list.skillsOn}
        importantForAccessibility={
          list.skillsOn ? "auto" : "no-hide-descendants"
        }
        style={{ gap: 28, opacity: list.skillsOn ? 1 : 0.45 }}
      >
        {repositories !== null && (
          <NewSkills list={list} repositories={repositories} />
        )}
        <TraycerSkills read={read} />
        {repositories !== null && repositories.length > 0 && (
          <Repositories list={list} repositories={repositories} />
        )}
      </View>
    </>
  );
}

interface MadeHere {
  readonly value: string;
  readonly label: string;
  readonly change: NewSkillsChange;
}

function madeHereOptions(
  offered: readonly SkillRepository[],
): readonly MadeHere[] {
  const inTraycer = (mode: "self_evolving" | "supervised", label: string) => ({
    value: mode,
    label,
    change: { mode, createdIn: null, followedSkillsPropose: undefined },
  });
  return [
    inTraycer("self_evolving", "Used at once"),
    inTraycer("supervised", "Wait for approval"),
    ...offered.map((repository) => ({
      value: repository.sourceId,
      label: `Pull request in ${followedRepositoryName(offered, repository)}`,
      change: {
        mode: undefined,
        createdIn: { sourceId: repository.sourceId, folder: null },
        followedSkillsPropose: undefined,
      },
    })),
  ];
}

/** How a skill made here starts, and one that a followed repository adds. */
function NewSkills({
  list,
  repositories,
}: {
  list: SkillList;
  repositories: readonly SkillRepository[];
}) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const made = useNewSkillsChange(environmentId);
  const followed = useNewSkillsChange(environmentId);
  const { newSkillsIn, reviewer } = list;
  // The one new skills go to stays, also once Traycer can no longer write there.
  const offered = repositories.filter(
    (repository) =>
      takesPullRequests(repository) ||
      repository.sourceId === newSkillsIn?.sourceId,
  );
  const target =
    offered.find(({ sourceId }) => sourceId === newSkillsIn?.sourceId) ?? null;
  const writable = target !== null && takesPullRequests(target);
  const options = madeHereOptions(offered);
  const saving = made.isPending ? made.variables.value : null;
  const value =
    options.find(({ label }) => label === saving)?.value ??
    newSkillsIn?.sourceId ??
    list.newSkillsMode;
  const propose =
    (followed.isPending
      ? followed.variables.change.followedSkillsPropose
      : undefined) ?? list.followedSkillsPropose;
  const said =
    target === null
      ? null
      : writable
        ? target.isPublic === true
          ? `New skills go to ${repositoryName(target)}, which is public.`
          : null
        : `Traycer can't write to ${repositoryName(target)}. New skills can't be saved.`;
  return (
    <Group
      title={definitions.newSkills.label}
      footer={[
        said,
        writable &&
          "A new skill raised from here as a pull request starts with agents proposing.",
        !reviewer && LOCK_TOOLTIP_MEMBER,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Choice
        label={definitions.madeHere.label}
        options={options.map((option) => option.value)}
        value={value}
        display={(each) =>
          options.find((option) => option.value === each)?.label ?? ""
        }
        disabled={!reviewer}
        accessory={made.isPending ? <Busy /> : undefined}
        onChange={(next) => {
          const picked = options.find((option) => option.value === next);
          if (picked !== undefined)
            made.mutate({
              change: picked.change,
              setting: definitions.newSkills.label,
              value: picked.label,
            });
        }}
      />
      {newSkillsIn !== null && target !== null && (
        <FolderRow
          repository={target}
          folder={newSkillsIn.folder ?? target.follow?.newSkillsFolder ?? ""}
          onPress={
            reviewer
              ? (folder) =>
                  pages.present(
                    definitions.newSkillsFolder.label,
                    <FolderSheet repository={target} folder={folder} />,
                    "fit",
                  )
              : null
          }
        />
      )}
      {offered.length > 0 && (
        <OptionRow
          label={definitions.fromFollowed.label}
          options={NEW_FOLLOWED_SKILL_OPTIONS}
          value={propose ? "auto_update_proposing" : "auto_update"}
          busy={followed.isPending}
          disabled={!reviewer}
          onChange={(setting) =>
            followed.mutate({
              change: {
                mode: undefined,
                createdIn: undefined,
                followedSkillsPropose: setting === "auto_update_proposing",
              },
              setting: definitions.fromFollowed.label,
              value: skillModeLabel(setting),
            })
          }
        />
      )}
    </Group>
  );
}

/** The path of `folder` from the top of the repository, for one inside the folder followed. */
function pathOf(repository: SkillRepository, folder: string): string {
  return [repository.subpath, folder].filter((part) => part !== "").join("/");
}

function FolderRow({
  repository,
  folder,
  onPress,
}: {
  repository: SkillRepository;
  folder: string;
  onPress: ((folder: string) => void) | null;
}) {
  return (
    <Row
      label={definitions.newSkillsFolder.label}
      value={`${pathOf(repository, folder)}/`}
      onPress={onPress === null ? undefined : () => onPress(folder)}
    />
  );
}

/**
 * Where in the repository new skills go. It is always inside the folder
 * followed: one made elsewhere would never arrive here.
 */
function FolderSheet({
  repository,
  folder,
}: {
  repository: SkillRepository;
  folder: string;
}) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const change = useNewSkillsChange(environmentId);
  const [typed, setTyped] = useState(folder);
  const refused =
    change.error instanceof NewSkillsFolderRefusedError
      ? `${pathOf(repository, change.error.folder)} can't hold skills. Choose another folder.`
      : null;
  const save = () => {
    const next = typed.trim().replace(/^\/+|\/+$/g, "");
    if (next === folder) {
      pages.back();
      return;
    }
    change.mutate(
      {
        change: {
          mode: undefined,
          createdIn: { sourceId: repository.sourceId, folder: next },
          followedSkillsPropose: undefined,
        },
        setting: definitions.newSkillsFolder.label,
        value: `${pathOf(repository, next)}/`,
      },
      { onSuccess: pages.back },
    );
  };
  return (
    <>
      <Group footer={refused}>
        {repository.subpath !== "" && <Row label={`${repository.subpath}/`} />}
        <Field
          label={definitions.newSkillsFolder.label}
          value={typed}
          autoFocus
          disabled={change.isPending}
          onChange={(text) => {
            change.reset();
            setTyped(text);
          }}
          onSubmit={save}
        />
      </Group>
      <MainButton
        label="Save"
        busy={change.isPending}
        disabled={refused !== null}
        onPress={save}
      />
    </>
  );
}

const LATER = ["on", "off"] as const;

function TraycerSkills({ read }: { read: ReadList }) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const change = useLaterTraycerSkillsChange(environmentId);
  const { list, rows } = read;
  const on = change.isPending ? change.variables : list.laterTraycerSkillsOn;
  const count = rows.filter(({ skill }) => skill === null).length;
  return (
    <Group
      title={definitions.traycerSkills.label}
      footer={list.reviewer ? null : LOCK_TOOLTIP_MEMBER}
    >
      <Row
        label="Show"
        value={`${count} on`}
        onPress={() =>
          pages.push(definitions.traycerSkills.label, <TraycerSkillList />)
        }
      />
      <Choice
        label={definitions.laterTraycerSkills.label}
        options={LATER}
        value={on ? "on" : "off"}
        display={(each) => (each === "on" ? "Turn it on" : "Leave it off")}
        disabled={!list.reviewer}
        accessory={change.isPending ? <Busy /> : undefined}
        onChange={(next) => change.mutate(next === "on")}
      />
    </Group>
  );
}

/** Traycer's skills that are on here. */
function TraycerSkillList() {
  const lists = useSkillLists();
  const open = useOpenListed();
  const rows = lists.read?.rows.filter(({ skill }) => skill === null) ?? [];
  return (
    <Page refresh={lists.reread}>
      <ListsStatus lists={lists} found={lists.read !== null} />
      {lists.read !== null && rows.length === 0 && (
        <Note>Nothing here yet.</Note>
      )}
      {rows.length > 0 && (
        <Group>
          {rows.map((row) => (
            <Row
              key={row.key}
              label={row.name}
              detail={row.descriptionLine}
              onPress={() => open(row)}
            />
          ))}
        </Group>
      )}
    </Page>
  );
}
