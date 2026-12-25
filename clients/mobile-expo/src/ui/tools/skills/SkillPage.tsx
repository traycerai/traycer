import { useCallback, type ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import type {
  DeletedRow,
  ListRow,
} from "@/components/settings/skill-store/skill-list-model";
import { ownedHere } from "@/components/settings/skill-store/skill-list-model";
import {
  customizedMark,
  derivedFromLine,
  followedSkillOptions,
  LOCK_TOOLTIP_MEMBER,
  pullRequestLine,
  READ_SKILL_FAILED,
  REMOVE_DESCRIPTION,
  removalQuestion,
  removedLine,
  removeTitle,
  skillModeOptions,
  sourceMark,
  takeAgainDescription,
  takeAgainTitle,
  TRAYCER_SKILL_MARK,
  UNAVAILABLE_WHILE_WAITING,
  waitingLine,
  whileInUse,
  whileWaiting,
  type SkillSettingOption,
} from "@/components/settings/skill-store/skill-dialog-words";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import {
  useSkillHistoryQuery,
  useSkillRepositoriesQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  updateToTake,
  useSkillRemove,
  useSkillSetMode,
  useSkillTakeUpdate,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  useTraycerSkillChange,
  useTraycerSkillChanging,
} from "@/hooks/skill-store/use-traycer-skill-mutation";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillIsCustomized,
  skillIsFollowed,
  skillSettingOf,
  skillSourceOf,
  type SkillDerivation,
  type SkillSetting,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  ownerEnvironmentName,
  reachWords,
  skillModeLabel,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import {
  confirmDestructive,
  Group,
  Note,
  Page,
  Row,
} from "../../settings/controls";
import { ChangeAppliesTo } from "./AppliesTo";
import { Differs } from "./Differs";
import { SkillFiles } from "./Files";
import { SkillHistory } from "./History";
import { useHeldWhile, useLeaveWhenGone } from "./leave";
import { useKeptFresh, useSkillLists } from "./lists";
import { Badge } from "./marks";
import { Options } from "./Options";
import { RestoreSkill } from "./Restore";
import { Review } from "./Review";
import { useIsViewer, useSkillEnvironment, useSkillPages } from "./scope";
import { ListsStatus, ReadFailed, Spinner } from "./status";
import { usePageTitle } from "./title";

/** Opens a row of the list. */
export function useOpenListed(): (row: ListRow) => void {
  const pages = useSkillPages();
  return useCallback(
    (row) =>
      pages.push(
        row.name,
        row.skill === null ? (
          <TraycerSkillPage name={row.name} />
        ) : (
          <SkillPage skillId={row.skill.skillId} />
        ),
      ),
    [pages],
  );
}

/** One skill in use: what is open on it, where it applies, its files. */
export function SkillPage({ skillId }: { skillId: string }) {
  useKeptFresh();
  const lists = useSkillLists();
  const writing = useSkillWriteOnItsWay(skillId);
  const listed = lists.read?.list.skills.find(
    (skill) => skill.skillId === skillId,
  );
  const inUse = listed === undefined || listed.inUse === null ? null : listed;
  const skill = useHeldWhile(inUse ?? undefined, writing);
  const leave = useLeaveWhenGone(
    lists.refused ||
      (lists.fresh.list && lists.read !== null && skill === undefined),
  );
  usePageTitle(skill?.inUse.name ?? null);
  return (
    <Page refresh={lists.reread}>
      <ListsStatus lists={lists} found={skill !== undefined} />
      {skill !== undefined && (
        <Skill skill={skill} rows={lists.read?.rows ?? []} leave={leave} />
      )}
    </Page>
  );
}

function Skill({
  skill,
  rows,
  leave,
}: {
  skill: SkillWithCopy;
  rows: readonly ListRow[];
  leave: () => void;
}) {
  const environment = useSkillEnvironment();
  const pages = useSkillPages();
  const { environmentId } = environment;
  const { skillId, inUse, owner } = skill;
  const version = useSkillVersionQuery(environmentId, skillId, inUse.version);
  const history = useSkillHistoryQuery(environmentId, skillId);
  const team = ownedHere(environment, owner) ? null : owner;
  const derived = history.data?.derivedFrom ?? null;
  const locked = useViewerLock();
  const writing = useSkillWriteOnItsWay(skillId);
  const changeable = changeableSkill(skill);
  const whileWaits =
    skill.waiting.length > 0 ? UNAVAILABLE_WHILE_WAITING : null;
  const appliesIn = {
    environmentId: owner.environmentId ?? environmentId,
    name: ownerEnvironmentName(owner),
    personal: owner.kind === "user",
  };
  const appliesOff =
    skillIsFollowed(skill) && !skill.reviewer
      ? LOCK_TOOLTIP_MEMBER
      : (locked ?? whileWaits);
  return (
    <>
      <Marks>
        {team !== null && <Badge label={team.name ?? "A team"} tone="muted" />}
        {skill.source !== null && (
          <Badge label={sourceMark(skill.source).label} tone="muted" />
        )}
        {skill.source?.customized && (
          <Badge
            label={customizedMark(skill.source, skill.mode).label}
            tone="muted"
          />
        )}
      </Marks>
      <OpenChanges skill={skill} />
      <Group
        footer={
          changeable === null
            ? null
            : (appliesOff ?? (skill.reviewer ? null : LOCK_TOOLTIP_MEMBER))
        }
      >
        <Row
          label="Applies to"
          value={reachWords(inUse.places, appliesIn.name).text}
          disabled={writing}
          onPress={
            changeable === null || appliesOff !== null
              ? undefined
              : () =>
                  pages.present(
                    "Applies to",
                    <ChangeAppliesTo
                      environment={appliesIn}
                      skill={changeable}
                      places={inUse.places}
                    />,
                    [0.7, 1],
                  )
          }
        />
        <Row
          label="Agents' changes"
          value={skillModeLabel(skillSettingOf(skill))}
          busy={writing}
          onPress={
            skill.reviewer
              ? () =>
                  pages.present(
                    inUse.name,
                    <SettingOptions skillId={skillId} />,
                    "fit",
                  )
              : undefined
          }
        />
        <Row
          label="History"
          onPress={() =>
            pages.push(
              "History",
              <SkillHistory
                subject={{ skillId, owner, inUse: inUse.version }}
              />,
            )
          }
        />
        {derived !== null && <DerivedFrom source={derived} rows={rows} />}
      </Group>
      <Differs skill={{ skill, name: inUse.name }} />
      {version.isError ? (
        <ReadFailed
          message={READ_SKILL_FAILED}
          retry={() => void version.refetch()}
        />
      ) : version.data === undefined ? (
        <Spinner label="Loading the skill" />
      ) : (
        <SkillFiles
          source={{ kind: "store", skillId, version: version.data.version }}
          files={version.data.files}
        />
      )}
      {changeable !== null && !skillIsFollowed(skill) && (
        <RemoveSkill
          skill={skill}
          target={changeable}
          team={team === null ? null : ownerEnvironmentName(team)}
          unavailable={locked ?? whileWaits}
          leave={leave}
        />
      )}
    </>
  );
}

function Marks({ children }: { children: ReactNode }) {
  return <View style={styles.marks}>{children}</View>;
}

function DerivedFrom({
  source,
  rows,
}: {
  source: SkillDerivation;
  rows: readonly ListRow[];
}) {
  const open = useOpenListed();
  const label = derivedFromLine(source);
  const row = rows.find(({ skill, name }) =>
    source.kind === "traycer_skill"
      ? skill === null && name === source.name
      : skill?.skillId === source.skillId,
  );
  return label === null ? null : (
    <Row label={label} onPress={row && (() => open(row))} />
  );
}

/** The change waiting here, and each pull request waiting in its repository. */
function OpenChanges({ skill }: { skill: SkillWithCopy }) {
  const pages = useSkillPages();
  const waiting = skill.waiting.at(0);
  const pullRequests = skillIsFollowed(skill) ? skill.pullRequests : [];
  if (waiting === undefined && pullRequests.length === 0) return null;
  const publisher = waiting && sourceUpdateName(waiting);
  const update = updateToTake(skill);
  return (
    <Group>
      {waiting !== undefined && (
        <Row
          label={
            publisher
              ? `${publisher} has an update.`
              : waitingLine(authorName(waiting.by), waiting.gone)
          }
          symbol="clock.badge.exclamationmark"
        />
      )}
      {waiting !== undefined &&
        (update === null ? (
          <Row
            label={skill.reviewer ? "Review" : "View"}
            onPress={() =>
              pages.push(
                "Review",
                <Review skillId={skill.skillId} version={waiting.version} />,
              )
            }
          />
        ) : (
          <TakeUpdate skill={skill} update={update} />
        ))}
      {pullRequests.map((pullRequest) => (
        <Row
          key={pullRequest.number}
          label={pullRequestLine(pullRequest)}
          symbol="arrow.triangle.pull"
          onPress={() => void Linking.openURL(pullRequest.url)}
        />
      ))}
    </Group>
  );
}

function TakeUpdate({
  skill,
  update,
}: {
  skill: SkillWithCopy;
  update: WaitingChange;
}) {
  const { environmentId } = useSkillEnvironment();
  const take = useSkillTakeUpdate(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  return (
    <Row
      label="Take update"
      chevron={false}
      busy={take.isPending}
      disabled={writing}
      onPress={() => take.mutate(update)}
    />
  );
}

/**
 * What the skill can be set to. Whether Traycer may open pull requests in a
 * followed skill's repository is asked of the environment that follows it.
 */
function useSettingOptions(
  skill: SkillWithCopy,
  onReview: (change: WaitingChange) => void,
): readonly SkillSettingOption<SkillSetting>[] {
  const { environmentId } = useSkillEnvironment();
  const source = skillSourceOf(skill);
  const followed = skillIsFollowed(skill) ? source : null;
  const repositories = useSkillRepositoriesQuery(
    followed !== null && skill.reviewer
      ? (skill.owner.environmentId ?? environmentId)
      : null,
  );
  if (followed === null) {
    const options = skillModeOptions(source, skill.owner.kind === "user");
    return skill.mode === "self_evolving"
      ? whileInUse(options, skill.waiting, skill.owner)
      : whileWaiting(options, skill.waiting, onReview);
  }
  const mayPropose = !!repositories.data?.some(
    (repository) =>
      repository.mayPropose &&
      repository.skills.some(({ skillId }) => skillId === skill.skillId),
  );
  return followedSkillOptions(followed, mayPropose || skill.agentsPropose);
}

function SettingOptions({ skillId }: { skillId: string }) {
  const skill = useSkillLists().read?.list.skills.find(
    (listed) => listed.skillId === skillId,
  );
  return skill === undefined || skill.inUse === null ? null : (
    <Setting skill={skill} />
  );
}

function Setting({ skill }: { skill: SkillWithCopy }) {
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const set = useSkillSetMode(environmentId, skill);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const options = useSettingOptions(skill, (change) => {
    pages.back();
    pages.push(
      "Review",
      <Review skillId={skill.skillId} version={change.version} />,
    );
  });
  const value = skillSettingOf(skill);
  const source = skillSourceOf(skill);
  const send = (setting: SkillSetting) => {
    set.mutate(setting);
    pages.back();
  };
  return (
    <Options
      options={options}
      value={value}
      disabled={writing}
      onPick={(setting) => {
        if (setting === value) pages.back();
        else if (
          setting === "auto_update" &&
          source !== null &&
          skillIsCustomized(skill)
        )
          confirmDestructive({
            title: takeAgainTitle(source),
            message: takeAgainDescription(source, skill.owner.kind === "user"),
            action: skillModeLabel("auto_update"),
            onConfirm: () => send(setting),
          });
        else send(setting);
      }}
    />
  );
}

function RemoveSkill({
  skill,
  target,
  team,
  unavailable,
  leave,
}: {
  skill: SkillWithCopy;
  target: ChangeableSkill;
  team: string | null;
  unavailable: string | null;
  leave: () => void;
}) {
  const { environmentId } = useSkillEnvironment();
  const remove = useSkillRemove(environmentId, target);
  const writing = useSkillWriteOnItsWay(skill.skillId);
  const viewer = useIsViewer(skill.owner.environmentId);
  const { title, description } = removalQuestion(skill, team, viewer);
  return (
    <Group footer={unavailable}>
      <Row
        label="Remove"
        symbol="trash"
        destructive
        busy={remove.isPending}
        disabled={writing || unavailable !== null}
        onPress={() =>
          confirmDestructive({
            title,
            message: description ?? "",
            action: "Remove",
            onConfirm: () =>
              remove.mutate(target.base, {
                onSuccess: (result) => {
                  if (result.kind === "written") leave();
                },
              }),
          })
        }
      />
    </Group>
  );
}

/** One of Traycer's skills: its text, and Remove. */
export function TraycerSkillPage({ name }: { name: string }) {
  useKeptFresh();
  const { environmentId } = useSkillEnvironment();
  const lists = useSkillLists();
  const changing = useTraycerSkillChanging(environmentId, name);
  const change = useTraycerSkillChange(environmentId, name);
  const locked = useViewerLock();
  const listed = lists.read?.list.traycerSkills.find(
    (skill) => skill.name === name && skill.off === null,
  );
  const skill = useHeldWhile(listed, changing);
  const leave = useLeaveWhenGone(
    lists.refused ||
      (lists.fresh.list && lists.read !== null && skill === undefined),
  );
  return (
    <Page refresh={lists.reread}>
      <ListsStatus lists={lists} found={skill !== undefined} />
      {skill !== undefined && (
        <>
          <Marks>
            <Badge label={TRAYCER_SKILL_MARK.label} tone="muted" />
          </Marks>
          <Differs skill={{ skill: null, name }} />
          <SkillFiles source={{ kind: "traycer" }} files={skill.files} />
          <Group footer={locked}>
            <Row
              label="Remove"
              symbol="trash"
              destructive
              busy={changing}
              disabled={locked !== null}
              onPress={() =>
                confirmDestructive({
                  title: removeTitle(name),
                  message: REMOVE_DESCRIPTION,
                  action: "Remove",
                  onConfirm: () => change.mutate(false, { onSuccess: leave }),
                })
              }
            />
          </Group>
        </>
      )}
    </Page>
  );
}

/** A removed skill: who removed it, the text it had, and the way back. */
export function RemovedSkillPage({ skillId }: { skillId: string }) {
  useKeptFresh();
  const lists = useSkillLists();
  const writing = useSkillWriteOnItsWay(skillId);
  const listed = lists.deletedView.rows?.find(
    (row) => row.skill.skillId === skillId,
  );
  const row = useHeldWhile(listed, writing);
  useLeaveWhenGone(
    lists.refused ||
      (lists.fresh.deleted &&
        lists.deletedRead &&
        row === undefined &&
        !writing),
  );
  return (
    <Page refresh={lists.reread}>
      <ListsStatus lists={lists} found={row !== undefined} />
      {row !== undefined && <Removed row={row} />}
    </Page>
  );
}

function Removed({ row }: { row: DeletedRow }) {
  const environment = useSkillEnvironment();
  const pages = useSkillPages();
  const { skill } = row;
  const { skillId, deleted } = skill;
  const version = useSkillVersionQuery(
    environment.environmentId,
    skillId,
    deleted.version,
  );
  const age = useCompactRelativeTime(deleted.at);
  return (
    <>
      <Note>{removedLine(authorNameInLine(deleted.by), age)}</Note>
      <Group>
        {(row.restore !== null || row.waiting) && (
          <Row label="Deleted">
            <RestoreSkill row={row} />
          </Row>
        )}
        <Row
          label="History"
          onPress={() =>
            pages.push(
              "History",
              <SkillHistory
                subject={{
                  skillId,
                  inUse: deleted.version,
                  owner: {
                    kind: environment.personal ? "user" : "team",
                    name: environment.name,
                    environmentId: environment.environmentId,
                  },
                }}
              />,
            )
          }
        />
      </Group>
      {version.isError ? (
        <ReadFailed
          message={READ_SKILL_FAILED}
          retry={() => void version.refetch()}
        />
      ) : version.data === undefined ? (
        <Spinner label="Loading the skill" />
      ) : (
        <SkillFiles
          source={{ kind: "store", skillId, version: version.data.version }}
          files={version.data.files}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  marks: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
  },
});
