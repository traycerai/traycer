import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import {
  DECLINED_DIFF_HEADINGS,
  HISTORY_DIFF_HEADINGS,
  READ_CHANGE_FAILED,
  READ_SKILL_FAILED,
  type DiffHeadings,
} from "@/components/settings/skill-store/skill-dialog-words";
import type { ListRow } from "@/components/settings/skill-store/skill-list-model";
import { useComparedChange } from "@/components/settings/skill-store/skill-version-change";
import { useSkillSeenMutation } from "@/hooks/skill-store/use-skill-seen-mutation";
import {
  useSkillActivityQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  ACTIVITY_PERIODS,
  decidedBy,
  decidedFrom,
  decisionSaid,
  decisionWords,
  endsRemoved,
  noChangesIn,
  OPENING_PERIOD,
  runWords,
  viewOf,
  viewOfDecision,
  whatHappened,
  type ChangeView,
  type Happened,
} from "@/lib/skill-store/skill-activity";
import type {
  ActivitySkill,
  Author,
} from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import { AppText, ContextMenu, Dot } from "../../parts";
import {
  Card,
  Group,
  Heading,
  Note,
  Page,
  Row,
  ScopeLine,
  useListProps,
} from "../../settings/controls";
import { useBarButtons } from "../../settings/frame";
import { Comparison, Moved } from "./Comparison";
import { SkillFiles } from "./Files";
import { useKeptFresh, useSkillLists } from "./lists";
import { Age, AuthorMark } from "./marks";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { useOpenListed } from "./SkillPage";
import { ReadFailed, SkillsOff, Spinner } from "./status";

/** A person who never looked has seen nothing: every change of someone else's is new. */
const NEVER_SEEN = Number.NEGATIVE_INFINITY;

/** One row, in the words and with the page it opens. */
interface Line {
  readonly key: string;
  readonly at: number;
  readonly isNew: boolean;
  readonly skillId: string | null;
  readonly name: string;
  readonly happened: string;
  readonly by: Author;
  readonly who: string;
  readonly opens:
    | { readonly kind: "change"; readonly change: ViewedChange }
    | { readonly kind: "url"; readonly url: string }
    | null;
}

interface ViewedChange {
  readonly skill: Pick<ActivitySkill, "skillId" | "owner">;
  readonly said: string;
  readonly at: number;
  readonly view: ChangeView;
  readonly headings: DiffHeadings;
}

function lineOf(happened: Happened): Line {
  const { at, isNew } = happened;
  if ("saved" in happened) {
    const { skill, run } = happened.saved;
    const [{ by }] = run;
    const view = viewOf(run);
    const words = runWords(run);
    return {
      key: `${skill.skillId}:${at}`,
      at,
      isNew,
      skillId: skill.skillId,
      name: skill.name,
      happened: words,
      by,
      who: authorName(by),
      opens: view && {
        kind: "change",
        change: {
          skill,
          said: `${words} · ${authorName(by)}`,
          at,
          view,
          headings: HISTORY_DIFF_HEADINGS,
        },
      },
    };
  }
  if ("decision" in happened) {
    const { decision } = happened;
    const by = decidedBy(decision);
    const view = viewOfDecision(decision);
    return {
      // A declined update can wait again and be decided on once more.
      key: `${decision.request}:${at}`,
      at,
      isNew,
      skillId: decision.skillId,
      name: decision.name,
      happened: [decisionWords(decision), decidedFrom(decision)]
        .filter((words) => words !== null)
        .join(" "),
      by,
      who: authorName(by),
      opens: view && {
        kind: "change",
        change: {
          skill: decision,
          said: decisionSaid(decision),
          at,
          view,
          headings:
            decision.outcome === "accepted"
              ? HISTORY_DIFF_HEADINGS
              : DECLINED_DIFF_HEADINGS,
        },
      },
    };
  }
  const { event } = happened;
  return {
    key: `${event.url}:${event.kind}:${at}`,
    at,
    isNew,
    skillId: event.skillId,
    name: event.name,
    happened: `Pull request #${event.number} ${event.kind}`,
    by: event.by,
    // Who merged or closed it is not known, and the name alone would say they did.
    who: `Proposed by ${authorName(event.by)}`,
    opens: { kind: "url", url: event.url },
  };
}

/** The list's rows by skill, without the ones the period left removed. */
function useListedRows(
  skills: readonly ActivitySkill[] | null,
): ReadonlyMap<string, ListRow> {
  const rows = useSkillLists().read?.rows;
  return useMemo(() => {
    const removed = new Set(
      (skills ?? []).filter(endsRemoved).map(({ skillId }) => skillId),
    );
    return new Map(
      (rows ?? []).flatMap((row) =>
        row.skill === null || removed.has(row.skill.skillId)
          ? []
          : [[row.skill.skillId, row] as const],
      ),
    );
  }, [rows, skills]);
}

/** What happened to the environment's skills over a period, newest first. */
export function Activity() {
  useKeptFresh();
  const { environmentId, name } = useSkillEnvironment();
  const pages = useSkillPages();
  const lists = useSkillLists();
  const listProps = useListProps();
  const { colors } = useAppearance();
  const [refreshing, setRefreshing] = useState(false);
  const [period, setPeriod] = useState(OPENING_PERIOD);
  const read = useSkillActivityQuery(environmentId, {
    kind: "hours",
    hours: period.hours,
  });
  // What is new is fixed at the visit's first answer. A kept one is from
  // before the last visit moved the seen moment.
  const [newAfter, setNewAfter] = useState<number | null>(null);
  if (
    newAfter === null &&
    read.isFetchedAfterMount &&
    read.isSuccess &&
    read.data !== null
  )
    setNewAfter(read.data.seenUpTo ?? NEVER_SEEN);
  const answer = newAfter === null ? null : (read.data ?? null);
  const readAt = answer?.readAt ?? null;
  const { mutate: markSeen } = useSkillSeenMutation("activity");
  const markAll = useSkillSeenMutation("activity");
  useEffect(() => {
    if (readAt !== null) markSeen({ environmentId, upTo: readAt });
  }, [environmentId, markSeen, readAt]);
  const lines = useMemo(
    () =>
      answer === null || newAfter === null
        ? []
        : whatHappened(answer, newAfter).map(lineOf),
    [answer, newAfter],
  );
  const listed = useListedRows(answer?.skills ?? null);
  const openSkill = useOpenListed();
  const open = useCallback(
    ({ opens, name: title }: Line, row: ListRow | null) => {
      if (opens?.kind === "url") void Linking.openURL(opens.url);
      else if (opens !== null)
        pages.push(title, <ChangePage viewed={opens.change} row={row} />);
      else if (row !== null) openSkill(row);
    },
    [openSkill, pages],
  );

  useBarButtons("right", [
    {
      label: "Mark all read",
      symbol: "checkmark.circle",
      disabled: markAll.isPending || !lines.some(({ isNew }) => isNew),
      menu: null,
      onPress: () => {
        if (readAt !== null)
          markAll.mutate(
            { environmentId, upTo: readAt },
            { onSuccess: () => setNewAfter(readAt) },
          );
      },
    },
    {
      label: "Period",
      symbol: "calendar",
      disabled: false,
      onPress: () => undefined,
      menu: ACTIVITY_PERIODS.map((each) => ({
        label: each.label,
        symbol: null,
        checked: each.hours === period.hours,
        destructive: false,
        disabled: false,
        onPress: () => setPeriod(each),
      })),
    },
  ]);
  return (
    <FlatList
      {...listProps}
      data={lines}
      keyExtractor={(line) => line.key}
      initialNumToRender={12}
      refreshControl={
        <RefreshControl
          tintColor={colors.muted}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void read.refetch().finally(() => setRefreshing(false));
          }}
        />
      }
      ListHeaderComponent={
        <View style={styles.header}>
          <ScopeLine />
          <SkillsOff lists={lists} />
          {read.data === null || read.isError ? (
            <ReadFailed
              message={skillsReadFailed(name)}
              retry={() => void read.refetch()}
            />
          ) : (
            answer === null && <Spinner label="Loading activity" />
          )}
          {answer !== null && <Heading>{period.label}</Heading>}
        </View>
      }
      ListEmptyComponent={
        answer === null ? undefined : (
          <Group>
            <Row label={noChangesIn(period)} />
          </Group>
        )
      }
      ListFooterComponent={
        lines.length === 0 ? undefined : (
          <View style={styles.footer}>
            <Note>A dot marks what is new since you last looked.</Note>
          </View>
        )
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === lines.length - 1}>
          <ActivityLine
            line={item}
            row={
              item.skillId === null ? null : (listed.get(item.skillId) ?? null)
            }
            last={index === lines.length - 1}
            open={open}
            openSkill={openSkill}
          />
        </Card>
      )}
    />
  );
}

const ActivityLine = memo(function ActivityLine({
  line,
  row,
  last,
  open,
  openSkill,
}: {
  line: Line;
  /** The skill in the list, while it is there. */
  row: ListRow | null;
  last: boolean;
  open: (line: Line, row: ListRow | null) => void;
  openSkill: (row: ListRow) => void;
}) {
  const { colors } = useAppearance();
  return (
    <ContextMenu
      items={
        row === null
          ? []
          : [
              {
                title: "Open skill",
                symbol: "book",
                onPress: () => openSkill(row),
              },
            ]
      }
    >
      <Pressable
        accessibilityRole="button"
        disabled={line.opens === null && row === null}
        onPress={() => open(line, row)}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <View style={styles.line}>
          {line.isNew && (
            <View accessibilityLabel="New since you last looked">
              <Dot tone="accent" />
            </View>
          )}
          <AppText
            kind="body"
            weight="500"
            numberOfLines={1}
            style={styles.shrink}
          >
            {line.name}
          </AppText>
          <View style={styles.fill} />
          <Age at={line.at} />
        </View>
        <AppText kind="subhead" numberOfLines={2}>
          {line.happened}
        </AppText>
        <View style={styles.line}>
          <AuthorMark author={line.by} />
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            style={styles.shrink}
          >
            {line.who}
          </AppText>
        </View>
        {!last && (
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
        )}
      </Pressable>
    </ContextMenu>
  );
});

/** The skill just before a change, beside the skill as the change left it. */
function ChangePage({
  viewed,
  row,
}: {
  viewed: ViewedChange;
  row: ListRow | null;
}) {
  const openSkill = useOpenListed();
  const { skill, view, headings } = viewed;
  return (
    <Page>
      <Group>
        <Row label={viewed.said}>
          <Age at={viewed.at} />
        </Row>
        {row !== null && (
          <Row label="Open skill" onPress={() => openSkill(row)} />
        )}
      </Group>
      {view.after === null ? (
        <WasHere
          skill={skill}
          version={view.before}
          heading={headings.before}
        />
      ) : (
        <Between
          skill={skill}
          before={view.before}
          after={view.after}
          headings={headings}
        />
      )}
    </Page>
  );
}

function Between({
  skill,
  before,
  after,
  headings,
}: {
  skill: ViewedChange["skill"];
  before: string | null;
  after: string;
  headings: DiffHeadings;
}) {
  const { environmentId } = useSkillEnvironment();
  const compared = useComparedChange({
    environmentId,
    skillId: skill.skillId,
    beforeVersion: before,
    afterVersion: after,
    keepPlaces: false,
  });
  return (
    <Comparison
      skill={skill}
      compared={compared}
      headings={headings}
      movedAs="chips"
      readFailed={READ_CHANGE_FAILED}
      entryFile={false}
      onDrawn={null}
    />
  );
}

/** A skill removed or moved away: where it applied, and its text as it was. */
function WasHere({
  skill,
  version,
  heading,
}: {
  skill: ViewedChange["skill"];
  version: string;
  heading: string;
}) {
  const { environmentId } = useSkillEnvironment();
  const read = useSkillVersionQuery(environmentId, skill.skillId, version);
  if (read.isError)
    return (
      <ReadFailed
        message={READ_SKILL_FAILED}
        retry={() => void read.refetch()}
      />
    );
  if (read.data === undefined) return <Spinner label="Loading the skill" />;
  return (
    <>
      <Moved from={read.data.places} to={[]} owner={skill.owner} />
      <Heading>{heading}</Heading>
      <SkillFiles
        source={{ kind: "store", skillId: skill.skillId, version }}
        files={read.data.files}
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: { gap: 16, paddingBottom: 4 },
  footer: { paddingTop: 10 },
  row: { gap: 4, paddingHorizontal: 16, paddingVertical: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  divider: {
    position: "absolute",
    left: 16,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
