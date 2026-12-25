import { memo, useCallback, useState } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { CUSTOMIZED } from "@/components/settings/skill-store/skill-dialog-words";
import type { WaitingRow } from "@/components/settings/skill-store/skill-list-model";
import {
  useSkillAnyWriteOnItsWay,
  useSkillBulkSettle,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  isNewSkill,
  skillIsCustomized,
  skillName,
  type SkillList,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  waitingRowKindLabel,
} from "@/lib/skill-store/skill-store-words";
import { useAppearance } from "../../appearance";
import { AppText, PrimaryButton, Symbol } from "../../parts";
import {
  Card,
  Group,
  Note,
  Row,
  ScopeLine,
  useListProps,
} from "../../settings/controls";
import { useBarButtons } from "../../settings/frame";
import {
  bulkQuestion,
  bulkSettlement,
  waitingSignature,
  type Choice,
} from "./bulk";
import { WithFooter } from "./Footer";
import { confirm } from "./leave";
import { useKeptFresh, useSkillLists } from "./lists";
import { Age, AuthorMark, Badge, reachOf } from "./marks";
import { Review } from "./Review";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { ListsStatus, SkillsOff } from "./status";
import { StoreSettings } from "./StoreSettings";

const NONE: ReadonlyMap<string, string> = new Map();

/** Every skill with a change waiting, longest waiting first. */
export function NeedsApproval() {
  useKeptFresh();
  const pages = useSkillPages();
  const environment = useSkillEnvironment();
  const lists = useSkillLists();
  const listProps = useListProps();
  const { colors } = useAppearance();
  const [refreshing, setRefreshing] = useState(false);
  /** The rows picked, each as it was when it was picked; null outside Select. */
  const [picked, setPicked] = useState<ReadonlyMap<string, string> | null>(
    null,
  );
  const settle = useSkillBulkSettle(environment.environmentId);
  const writing = useSkillAnyWriteOnItsWay();
  const busy = settle.isPending || writing;
  const rows = lists.read?.waiting ?? [];
  const mine = rows.filter(({ skill }) => skill.reviewer);
  const selecting = picked !== null && mine.length > 0;
  const chosen = selecting
    ? mine.filter(
        (row) => picked.get(row.skill.skillId) === waitingSignature(row),
      )
    : [];

  const review = useCallback(
    (row: WaitingRow) =>
      pages.push(
        skillName(row.skill),
        <Review skillId={row.skill.skillId} version={row.changes[0].version} />,
      ),
    [pages],
  );
  const toggle = useCallback(
    (row: WaitingRow) =>
      setPicked((now) => {
        const next = new Map(now);
        const signature = waitingSignature(row);
        if (next.get(row.skill.skillId) === signature)
          next.delete(row.skill.skillId);
        else next.set(row.skill.skillId, signature);
        return next;
      }),
    [],
  );

  const send = (choice: Choice, targets: readonly WaitingRow[]) => {
    if (lists.read === null) return;
    settle.mutate(
      bulkSettlement(choice, targets, lists.read.list.newSkillsMode),
      {
        onSuccess: ({ settled, stale }) => {
          if (settled.length > 0 || stale > 0) setPicked(null);
        },
      },
    );
  };
  const decide = (choice: Choice) => {
    const [first] = chosen;
    if (
      choice === "accept" &&
      chosen.length === 1 &&
      first.changes.length > 1
    ) {
      review(first);
      return;
    }
    const question = bulkQuestion(choice, chosen, environment.personal);
    if (question === null) {
      send(choice, chosen);
      return;
    }
    const { title, message, action, targets } = question;
    if (action === null) Alert.alert(title, message);
    else
      confirm({
        title,
        message,
        action,
        onConfirm: () => send(choice, targets),
      });
  };

  const button = (label: string, onPress: () => void) => ({
    label,
    symbol: null,
    disabled: busy,
    menu: null,
    onPress,
  });
  useBarButtons(
    "right",
    mine.length === 0
      ? []
      : selecting
        ? [
            chosen.length > 0
              ? button("Clear", () => setPicked(NONE))
              : button("Select all", () =>
                  setPicked(
                    new Map(
                      mine.map((row) => [
                        row.skill.skillId,
                        waitingSignature(row),
                      ]),
                    ),
                  ),
                ),
            button("Done", () => setPicked(null)),
          ]
        : [button("Select", () => setPicked(NONE))],
  );
  const pending = settle.isPending ? settle.variables.choice : null;
  return (
    <WithFooter
      footer={
        selecting ? (
          <>
            <PrimaryButton
              kind="secondary"
              label="Decline"
              busy={pending === "decline"}
              disabled={busy || chosen.length === 0}
              style={styles.fill}
              onPress={() => decide("decline")}
            />
            <PrimaryButton
              label={chosen.length === 0 ? "Accept" : `Accept ${chosen.length}`}
              busy={pending === "accept"}
              disabled={busy || chosen.length === 0}
              style={styles.fill}
              onPress={() => decide("accept")}
            />
          </>
        ) : null
      }
    >
      <FlatList
        {...listProps}
        data={rows}
        keyExtractor={(row) => row.skill.skillId}
        initialNumToRender={10}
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
            <ListsStatus lists={lists} found={lists.read !== null} />
            {rows.length > 0 && mine.length === 0 && (
              <Note>An admin decides.</Note>
            )}
            {lists.read !== null && (
              <NewSkillsWait
                list={lists.read.list}
                rows={rows}
                changeable={mine.length > 0}
              />
            )}
          </View>
        }
        ListEmptyComponent={
          lists.read === null ? undefined : (
            <Group>
              <Row label="Nothing waits." />
            </Group>
          )
        }
        renderItem={({ item, index }) => (
          <Card first={index === 0} last={index === rows.length - 1}>
            <WaitingLine
              row={item}
              last={index === rows.length - 1}
              picked={
                selecting && item.skill.reviewer
                  ? picked.get(item.skill.skillId) === waitingSignature(item)
                  : null
              }
              disabled={selecting && busy}
              onPress={selecting && item.skill.reviewer ? toggle : review}
            />
          </Card>
        )}
      />
    </WithFooter>
  );
}

/** Says why new skills are here, with the way to change that. */
function NewSkillsWait({
  list,
  rows,
  changeable,
}: {
  list: SkillList;
  rows: readonly WaitingRow[];
  changeable: boolean;
}) {
  const { name } = useSkillEnvironment();
  const pages = useSkillPages();
  // New skills raised in a repository do not wait here, whatever their mode.
  if (
    list.newSkillsMode !== "supervised" ||
    list.newSkillsIn !== null ||
    !rows.some(({ skill }) => isNewSkill(skill))
  )
    return null;
  const said = `New skills in ${name} wait for approval.`;
  return changeable ? (
    <Group>
      <Row
        label={said}
        value="Change"
        onPress={() => pages.push("Skill settings", <StoreSettings />)}
      />
    </Group>
  ) : (
    <Note>{said}</Note>
  );
}

const WaitingLine = memo(function WaitingLine({
  row,
  last,
  picked,
  disabled,
  onPress,
}: {
  row: WaitingRow;
  last: boolean;
  /** Null while rows are not being picked. */
  picked: boolean | null;
  disabled: boolean;
  onPress: (row: WaitingRow) => void;
}) {
  const { colors } = useAppearance();
  const { skill, changes } = row;
  const reach = reachOf(row.places, skill.owner);
  return (
    <Pressable
      accessibilityRole={picked === null ? "button" : "checkbox"}
      accessibilityState={
        picked === null ? undefined : { checked: picked, disabled }
      }
      disabled={disabled}
      onPress={() => onPress(row)}
      style={({ pressed }) => [
        styles.row,
        pressed && { backgroundColor: colors.selected },
      ]}
    >
      {picked !== null && (
        <Symbol
          name={picked ? "checkmark.circle.fill" : "circle"}
          size={22}
          color={picked ? colors.accent : colors.muted}
        />
      )}
      <View style={styles.words}>
        <View style={styles.line}>
          <AppText
            kind="body"
            weight="500"
            numberOfLines={1}
            style={styles.shrink}
          >
            {skillName(skill)}
          </AppText>
          {skillIsCustomized(skill) && (
            <Badge label={CUSTOMIZED} tone="notice" />
          )}
          <View style={styles.fill} />
          <Age at={row.latestAt} />
        </View>
        <AppText kind="footnote" tone="notice">
          {waitingRowKindLabel(skill, changes)}
        </AppText>
        {row.descriptionLine.length > 0 && (
          <AppText kind="subhead" tone="muted" numberOfLines={2}>
            {row.descriptionLine}
          </AppText>
        )}
        <View style={styles.line}>
          <AuthorMark author={changes[0].by} />
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            style={styles.shrink}
          >
            {changes.map(({ by }) => authorName(by)).join(", ")}
            {reach === null ? "" : ` · ${reach}`}
          </AppText>
        </View>
      </View>
      {!last && (
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  header: { gap: 16, paddingBottom: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  words: { flex: 1, gap: 4 },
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
