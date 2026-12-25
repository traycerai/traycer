import { useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TRAYCER_SKILL_MARK } from "@/components/settings/skill-store/skill-dialog-words";
import type {
  DeletedRow,
  RemovedTraycerSkill,
} from "@/components/settings/skill-store/skill-list-model";
import { useViewerLock } from "@/components/settings/skill-store/viewer-lock";
import type { Author } from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import {
  Card,
  Group,
  Note,
  Row,
  ScopeLine,
  useListProps,
} from "../../settings/controls";
import { useKeptFresh, useSkillLists } from "./lists";
import { Age, AuthorMark, Badge } from "./marks";
import { RestoreSkill, RestoreTraycerSkill } from "./Restore";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { RemovedSkillPage } from "./SkillPage";
import { ReadFailed, SkillsOff, Spinner } from "./status";

type Item =
  | { readonly key: string; readonly at: number; readonly row: DeletedRow }
  | {
      readonly key: string;
      readonly at: number;
      readonly traycer: RemovedTraycerSkill;
    };

/** The skills removed here, newest first, each with the way back. */
export function Deleted() {
  useKeptFresh();
  const { name } = useSkillEnvironment();
  const lists = useSkillLists();
  const locked = useViewerLock();
  const listProps = useListProps();
  const { colors } = useAppearance();
  const [refreshing, setRefreshing] = useState(false);
  const { rows, traycerSkills, failed } = lists.deletedView;
  const items = useMemo(
    (): readonly Item[] =>
      [
        ...(rows ?? []).map((row) => ({
          key: row.skill.skillId,
          at: row.skill.deleted.at,
          row,
        })),
        ...(rows === undefined ? [] : traycerSkills).map((traycer) => ({
          key: `traycer:${traycer.name}`,
          at: traycer.at ?? 0,
          traycer,
        })),
      ].sort((a, b) => b.at - a.at),
    [rows, traycerSkills],
  );
  return (
    <FlatList
      {...listProps}
      data={items}
      keyExtractor={(item) => item.key}
      refreshControl={
        <RefreshControl
          tintColor={colors.muted}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void lists.reread().finally(() => setRefreshing(false));
          }}
        />
      }
      ListHeaderComponent={
        <View style={styles.header}>
          <ScopeLine />
          <SkillsOff lists={lists} />
          {failed ? (
            <ReadFailed
              message={skillsReadFailed(name)}
              retry={() => void lists.reread()}
            />
          ) : (
            rows === undefined && <Spinner label="Loading deleted skills" />
          )}
        </View>
      }
      ListEmptyComponent={
        rows === undefined || failed ? undefined : (
          <Group>
            <Row label="Nothing removed." />
          </Group>
        )
      }
      ListFooterComponent={
        locked !== null && items.length > 0 ? <Note>{locked}</Note> : undefined
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === items.length - 1}>
          <RemovedLine item={item} last={index === items.length - 1} />
        </Card>
      )}
    />
  );
}

function RemovedLine({ item, last }: { item: Item; last: boolean }) {
  const { colors } = useAppearance();
  const pages = useSkillPages();
  const divider = !last && (
    <View style={[styles.divider, { backgroundColor: colors.border }]} />
  );
  if ("traycer" in item) {
    const { name, by, at } = item.traycer;
    return (
      <View style={styles.row}>
        <Words
          name={name}
          by={
            at === null
              ? null
              : {
                  person: by,
                  avatarUrl: null,
                  bot: null,
                  source: null,
                  agent: null,
                }
          }
          at={item.at}
          builtIn
        />
        <RestoreTraycerSkill name={name} />
        {divider}
      </View>
    );
  }
  const { skill } = item.row;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() =>
        pages.push(skill.name, <RemovedSkillPage skillId={skill.skillId} />)
      }
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      <Words
        name={skill.name}
        by={skill.deleted.by}
        at={item.at}
        builtIn={false}
      />
      <RestoreSkill row={item.row} />
      {divider}
    </Pressable>
  );
}

function Words({
  name,
  by,
  at,
  builtIn,
}: {
  name: string;
  /** Null for one of Traycer's skills that arrived off. */
  by: Author | null;
  at: number;
  builtIn: boolean;
}) {
  return (
    <View style={styles.words}>
      <View style={styles.line}>
        <AppText kind="body" numberOfLines={1} style={styles.shrink}>
          {name}
        </AppText>
        {builtIn && <Badge label={TRAYCER_SKILL_MARK.label} tone="muted" />}
      </View>
      {by !== null && (
        <View style={styles.line}>
          <AuthorMark author={by} />
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            style={styles.shrink}
          >
            {authorName(by)}
          </AppText>
          <Age at={at} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { gap: 16, paddingBottom: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  words: { flex: 1, gap: 4 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  shrink: { flexShrink: 1 },
  divider: {
    position: "absolute",
    left: 16,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
