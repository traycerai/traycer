import { memo, useMemo } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import {
  derivedFromLine,
  HISTORY_DIFF_HEADINGS,
  HISTORY_EVENTS,
  READ_SKILL_FAILED,
  RESTORE_STOPS_FOLLOWING_TITLE,
  restoreStopsFollowingDescription,
  UNAVAILABLE_WHILE_FROZEN,
  UNAVAILABLE_WHILE_WAITING,
} from "@/components/settings/skill-store/skill-dialog-words";
import {
  historyEntries,
  type HistoryEntry,
} from "@/components/settings/skill-store/skill-history-entries";
import {
  shiftLine,
  useComparedChange,
} from "@/components/settings/skill-store/skill-version-change";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import {
  useSkillHistoryQuery,
  useSkillListQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  changeableSkill,
  useSkillRestore,
  useSkillWriteOnItsWay,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  skillIsFollowed,
  type ListedSkill,
  type SkillOwner,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  ownerEnvironmentName,
} from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import { AppText, Symbol } from "../../parts";
import {
  Card,
  Group,
  Note,
  Page,
  Row,
  useListProps,
} from "../../settings/controls";
import { useNavigator } from "../../shell/navigator";
import { Comparison } from "./Comparison";
import { confirm } from "./leave";
import { useKeptFresh } from "./lists";
import { Age, AuthorMark, Badge } from "./marks";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { ReadFailed, Spinner } from "./status";

/** The skill whose history it is. `inUse` is the version in use here. */
export interface HistorySubject {
  readonly skillId: string;
  readonly owner: SkillOwner;
  readonly inUse: string;
}

/** A skill's versions, newest first, each a tap from what it changed. */
export function SkillHistory({ subject }: { subject: HistorySubject }) {
  useKeptFresh();
  const { environmentId } = useSkillEnvironment();
  const pages = useSkillPages();
  const listProps = useListProps();
  const history = useSkillHistoryQuery(environmentId, subject.skillId);
  const { data } = history;
  const drawn = useMemo(
    () => (data ? historyEntries(data, subject.inUse) : null),
    [data, subject.inUse],
  );
  if (!data || drawn === null)
    return (
      <Page>
        {data === null || history.isError ? (
          <ReadFailed
            message={READ_SKILL_FAILED}
            retry={() => void history.refetch()}
          />
        ) : (
          <Spinner label="Loading history" />
        )}
      </Page>
    );
  const { entries, currentVersion, createdVersion } = drawn;
  const derived = data.derivedFrom && derivedFromLine(data.derivedFrom);
  return (
    <FlatList
      {...listProps}
      data={entries}
      keyExtractor={(entry) => entry.version}
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === entries.length - 1}>
          <Entry
            entry={item}
            current={item.version === currentVersion}
            created={item.version === createdVersion}
            derivedFrom={item.version === createdVersion ? derived : null}
            last={index === entries.length - 1}
            open={() =>
              pages.push(
                authorName(item.by),
                <VersionPage
                  subject={subject}
                  entry={item}
                  current={item.version === currentVersion}
                  onOpenSkill={null}
                />,
              )
            }
          />
        </Card>
      )}
    />
  );
}

const Entry = memo(function Entry({
  entry,
  current,
  created,
  derivedFrom,
  last,
  open,
}: {
  entry: HistoryEntry;
  current: boolean;
  created: boolean;
  derivedFrom: string | null;
  last: boolean;
  open: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={open}
      style={({ pressed }) => [
        styles.entry,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      <View style={styles.line}>
        <AuthorMark author={entry.by} />
        <AppText
          kind="subhead"
          weight="500"
          numberOfLines={1}
          style={styles.name}
        >
          {authorName(entry.by)}
        </AppText>
        {current && <Badge label="Current" tone="success" />}
        {created && <Badge label="Created" tone="muted" />}
        <View style={styles.fill} />
        <Age at={entry.at} />
        <Symbol name="chevron.right" size={12} color={colors.muted} />
      </View>
      {derivedFrom !== null && (
        <AppText kind="footnote" tone="muted">
          {derivedFrom}
        </AppText>
      )}
      <AppText kind="subhead" numberOfLines={3}>
        {entry.reason}
      </AppText>
      {entry.approvedBy !== null && (
        <AppText kind="footnote" tone="muted">
          Approved by {entry.approvedBy}
        </AppText>
      )}
      {!last && (
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
      )}
    </Pressable>
  );
});

/** What one version changed, with the way back to it. */
export function VersionPage({
  subject,
  entry,
  current,
  onOpenSkill,
}: {
  subject: HistorySubject;
  entry: HistoryEntry;
  current: boolean;
  /** Null where the skill's own page is a step back. */
  onOpenSkill: (() => void) | null;
}) {
  const { environmentId } = useSkillEnvironment();
  const navigator = useNavigator();
  const compared = useComparedChange({
    environmentId,
    skillId: subject.skillId,
    beforeVersion: entry.beforeVersion,
    afterVersion: entry.version,
    keepPlaces: false,
  });
  const skill = useSkillListQuery(environmentId).data?.skills.find(
    ({ skillId }) => skillId === subject.skillId,
  );
  const said =
    entry.event !== null
      ? HISTORY_EVENTS[entry.event].said
      : compared.kind === "read"
        ? shiftLine(compared.change, ownerEnvironmentName(subject.owner))
        : null;
  const { chat } = entry;
  const goesBack =
    !current && compared.kind === "read" && !compared.change.gone;
  return (
    <Page>
      <Group>
        <Row label={entry.reason}>
          <Age at={entry.at} />
        </Row>
        {entry.approvedBy !== null && (
          <Row label="Approved by" value={entry.approvedBy} />
        )}
        {onOpenSkill !== null && (
          <Row label="Open skill" onPress={onOpenSkill} />
        )}
        {chat !== null && (
          <Row
            label="Open in chat"
            symbol="bubble.left.and.text.bubble.right"
            onPress={() =>
              navigator.openChatId(
                { id: chat.taskId, title: chat.taskName ?? "" },
                chat.chatId,
                { jump: { kind: "block", blockId: chat.blockId } },
              )
            }
          />
        )}
      </Group>
      {said !== null && <Note>{said}</Note>}
      {goesBack && skill !== undefined && (
        <Restore skill={skill} entry={entry} />
      )}
      <Comparison
        skill={subject}
        compared={compared}
        headings={HISTORY_DIFF_HEADINGS}
        movedAs={null}
        readFailed={READ_SKILL_FAILED}
        entryFile
        onDrawn={null}
      />
    </Page>
  );
}

function Restore({
  skill,
  entry,
}: {
  skill: ListedSkill;
  entry: HistoryEntry;
}) {
  // A followed skill goes back to an earlier text in its repository.
  const target = skillIsFollowed(skill) ? null : changeableSkill(skill);
  return target === null ? null : (
    <RestoreButton skill={skill} target={target} entry={entry} />
  );
}

function RestoreButton({
  skill,
  target,
  entry,
}: {
  skill: ListedSkill;
  target: ChangeableSkill;
  entry: HistoryEntry;
}) {
  const { environmentId } = useSkillEnvironment();
  const locked = useViewerLock();
  const restore = useSkillRestore(environmentId, target);
  const writing = useSkillWriteOnItsWay(target.skillId);
  const unavailable =
    locked ??
    (skill.mode === "frozen"
      ? UNAVAILABLE_WHILE_FROZEN
      : skill.waiting.length > 0
        ? UNAVAILABLE_WHILE_WAITING
        : null);
  const stopsFollowing =
    skill.mode === "auto_update" &&
    skill.reviewer &&
    (entry.customized ?? entry.version !== (skill.source?.settled ?? null));
  const send = () =>
    restore.mutate({ base: target.base, version: entry.version });
  return (
    <Group footer={unavailable}>
      <Row
        label="Restore this version"
        symbol="arrow.uturn.backward"
        chevron={false}
        busy={restore.isPending}
        disabled={writing || unavailable !== null}
        onPress={() => {
          if (!stopsFollowing) {
            send();
            return;
          }
          confirm({
            title: RESTORE_STOPS_FOLLOWING_TITLE,
            message: restoreStopsFollowingDescription(
              skill.owner.kind === "user",
            ),
            action: "Restore",
            onConfirm: send,
          });
        }}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  entry: { gap: 4, paddingHorizontal: 16, paddingVertical: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 7 },
  name: { flexShrink: 1 },
  fill: { flex: 1 },
  divider: {
    position: "absolute",
    left: 16,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
