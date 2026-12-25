import { Fragment, memo, useMemo, type ReactNode } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { rowAllowsTaskMove } from "@/hooks/task-move/use-task-move-teams";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  historyRowTimeMs,
  type HistoryItem,
  type HistorySortOption,
} from "@/components/home/data/home-page.data";
import { historyItemDisplayTitle } from "@/components/epics/history-item-title";
import { historyPinUnavailableReason } from "@/components/epics/history-pin-availability";
import {
  historyItemIsOrganizable,
  historyRepoName,
  historyRowLabel,
  historySearchMatch,
  splitAtMatch,
} from "@/components/epics/history-row-facts";
import {
  historyRowProvenance,
  historyRowProvenanceLabel,
} from "@/components/epics/history-row-provenance";
import { harnessDisplayName } from "@/components/session-import/session-import-model";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import { useAppearance } from "../../appearance";
import {
  age,
  AppText,
  ContextMenu,
  Dot,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  type MenuItem,
  type SwipeAction,
  type Tone,
} from "../../parts";
import type { Remote } from "../../../live/directory/rpc";
import { useReadable } from "../../../live/directory/use-readable";
import { FactoryBadge, LabelDot } from "./marks";
import { taskStatus, type TaskStatus } from "./status";

export interface TaskRowActions {
  readonly open: (item: HistoryItem) => void;
  readonly pin: (item: HistoryItem, pinned: boolean) => void;
  readonly rename: (item: HistoryItem, title: string) => void;
  readonly setKind: (item: HistoryItem, kind: TaskKind) => void;
  readonly labels: ((item: HistoryItem) => void) | null;
  readonly move: (item: HistoryItem) => void;
  /** Adds to or takes from the selection, starting one when there is none. */
  readonly pick: (item: HistoryItem) => void;
  readonly remove: (item: HistoryItem) => void;
}

export interface TaskRowContext {
  readonly remote: Remote | null;
  readonly query: string;
  readonly sort: HistorySortOption;
  readonly filteredLabels: readonly string[];
  readonly teamName: (teamId: string) => string;
  /** Whether this computer can pin a task it alone holds. */
  readonly pinsLocal: boolean;
  readonly changesKind: boolean;
  readonly actions: TaskRowActions;
}

export const TaskRow = memo(function TaskRow({
  item,
  isOpen,
  picked,
  context,
}: {
  item: HistoryItem;
  /** The task is on this phone's open list. */
  isOpen: boolean;
  /** Null while no tasks are being selected. */
  picked: boolean | null;
  context: TaskRowContext;
}) {
  const { colors } = useAppearance();
  const { actions, remote } = context;
  const title = historyItemDisplayTitle(item);
  const canDelete = remote !== null && canDeleteHistoryItem(item, true);
  const at = historyRowTimeMs(item, context.sort);
  const pinnable =
    remote !== null &&
    historyPinUnavailableReason(item, true, context.pinsLocal) === null;
  const selecting = picked !== null;
  const status = useReadable(
    useMemo(() => taskStatus(remote, item.epicId), [remote, item.epicId]),
  );

  const imported = useImported(item, actions.labels !== null);

  const swipes: SwipeAction[] =
    !selecting && canDelete
      ? [
          {
            title: "Delete",
            symbol: "trash",
            destructive: true,
            onPress: () => actions.remove(item),
          },
        ]
      : [];
  const pins: SwipeAction[] =
    !selecting && pinnable
      ? [
          {
            title: item.isPinned ? "Unpin" : "Pin",
            symbol: item.isPinned ? "pin.slash" : "pin",
            onPress: () => actions.pin(item, !item.isPinned),
          },
        ]
      : [];
  const body = (
    <Pressable
      accessibilityRole={selecting ? "checkbox" : "button"}
      accessibilityState={
        selecting ? { checked: picked, disabled: !canDelete } : undefined
      }
      accessibilityLabel={[
        title,
        status && statusWords[status],
        imported,
        isOpen && "Open",
        item.isPinned && "Pinned",
        age(at),
      ]
        .filter(Boolean)
        .join(", ")}
      disabled={selecting && !canDelete}
      onPress={() => (selecting ? actions.pick(item) : actions.open(item))}
      {...swipeAccessibility([...pins, ...swipes])}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: colors.background },
        (pressed || picked) && { backgroundColor: colors.selected },
      ]}
    >
      {selecting && (
        <Symbol
          name={picked ? "checkmark.circle.fill" : "circle"}
          size={21}
          color={
            picked ? colors.accent : canDelete ? colors.muted : colors.border
          }
        />
      )}
      <View style={styles.icon}>
        {item.kind === "factory" ? (
          <FactoryBadge color={item.badgeColor ?? null} size={20} />
        ) : (
          <Symbol
            name={
              item.taskType === "phase"
                ? "list.bullet.rectangle"
                : "square.stack.3d.up"
            }
            size={18}
            color={colors.muted}
          />
        )}
      </View>
      <View style={styles.words}>
        <View style={styles.line}>
          <AppText
            kind="body"
            weight="500"
            numberOfLines={1}
            style={styles.title}
          >
            <Match text={title} query={context.query} />
          </AppText>
          {imported && status !== "unread" && <Dot tone="accent" />}
          {status && <Status status={status} />}
          {isOpen && <Mark text="Open" tone="muted" />}
        </View>
        <Details item={item} context={context} />
      </View>
      <AppText kind="caption" tone="muted" style={styles.time}>
        {age(at)}
      </AppText>
    </Pressable>
  );
  if (selecting) return body;
  return (
    <SwipeRow leading={pins} trailing={swipes}>
      <ContextMenu items={rowMenu(item, title, pinnable, canDelete, context)}>
        {body}
      </ContextMenu>
    </SwipeRow>
  );
});

/**
 * What an imported task not opened yet says of itself. A task in the cloud
 * carries the Imported label instead, where the computer has labels.
 */
function useImported(item: HistoryItem, hasLabels: boolean): string | null {
  const from = useImportedUnseenStore((state) => state.unseen[item.epicId]);
  const labelled =
    hasLabels &&
    item.taskType === "epic" &&
    !item.isLocalHome &&
    !item.isPreservedOrphan;
  if (from === undefined || labelled) return null;
  return from === null
    ? "Imported, not opened yet"
    : `Imported from ${harnessDisplayName(from)}, not opened yet`;
}

function rowMenu(
  item: HistoryItem,
  title: string,
  pinnable: boolean,
  canDelete: boolean,
  { actions, changesKind, remote }: TaskRowContext,
): readonly MenuItem[] {
  if (!remote) return [];
  const canEdit = canEditHistoryItemTitle(item, true);
  const organizes = historyItemIsOrganizable(item) && canEdit;
  const kind = item.kind ?? "task";
  const { labels } = actions;
  return [
    ...(pinnable
      ? [
          {
            title: item.isPinned ? "Unpin" : "Pin",
            symbol: item.isPinned ? ("pin.slash" as const) : ("pin" as const),
            onPress: () => actions.pin(item, !item.isPinned),
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            title: "Rename…",
            symbol: "pencil" as const,
            onPress: () => askName(title, (next) => actions.rename(item, next)),
          },
        ]
      : []),
    ...(organizes && labels
      ? [
          {
            title: "Labels…",
            symbol: "tag" as const,
            onPress: () => labels(item),
          },
        ]
      : []),
    ...(organizes && changesKind
      ? [
          {
            title: "Type",
            symbol: "square.stack.3d.up" as const,
            children: (["task", "factory"] as const).map((value) => ({
              title: value === "task" ? "Task" : "Factory",
              selected: kind === value,
              onPress: () => {
                if (kind !== value) actions.setKind(item, value);
              },
            })),
          },
        ]
      : []),
    ...(historyItemIsOrganizable(item) &&
    rowAllowsTaskMove({
      teamId: item.teamId ?? null,
      permissionRole: item.permissionRole,
    })
      ? [
          {
            title: "Move to…",
            symbol: "arrow.right.square" as const,
            onPress: () => actions.move(item),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            title: "Select",
            symbol: "checkmark.circle" as const,
            onPress: () => actions.pick(item),
          },
          {
            title: "Delete…",
            symbol: "trash" as const,
            destructive: true,
            onPress: () => actions.remove(item),
          },
        ]
      : []),
  ];
}

function askName(title: string, rename: (title: string) => void) {
  Alert.prompt(
    "Rename task",
    undefined,
    [
      { text: "Cancel", style: "cancel" },
      {
        text: "Rename",
        onPress: (typed: string | undefined) => {
          const next = typed?.trim();
          if (next && next !== title) rename(next);
        },
      },
    ],
    "plain-text",
    title,
  );
}

const statusWords = {
  failed: "Failed",
  needsYou: "Needs you",
  working: "An agent is working",
  background: "An agent is working in the background",
  unread: "Unread",
};

function Status({ status }: { status: Exclude<TaskStatus, null> }) {
  const { colors } = useAppearance();
  switch (status) {
    case "failed":
    case "needsYou":
      return (
        <Mark
          text={statusWords[status]}
          tone={status === "failed" ? "error" : "notice"}
        />
      );
    case "working":
    case "background":
      return (
        <Symbol
          name="ellipsis"
          size={14}
          weight="bold"
          color={status === "working" ? colors.accent : colors.muted}
        />
      );
    case "unread":
      return <Dot tone="accent" />;
  }
}

function Mark({ text, tone }: { text: string; tone: Tone }) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.mark, { backgroundColor: `${colors[tone]}24` }]}>
      <AppText kind="caption" weight="600" tone={tone}>
        {text}
      </AppText>
    </View>
  );
}

function Match({ text, query }: { text: string; query: string }) {
  const { colors } = useAppearance();
  if (!query) return text;
  const { before, match, after } = splitAtMatch(text, query);
  return (
    <>
      {before}
      {!!match && (
        <AppText
          kind="body"
          style={[styles.match, { backgroundColor: `${colors.notice}40` }]}
        >
          {match}
        </AppText>
      )}
      {after}
    </>
  );
}

/**
 * What the search found where the title does not show it, then label,
 * repository, who shares it, and what is wrong with the copy if anything is.
 */
function Details({
  item,
  context,
}: {
  item: HistoryItem;
  context: TaskRowContext;
}) {
  const match = historySearchMatch(item, context.query);
  const label = historyRowLabel(
    item.organization?.labels ?? [],
    context.filteredLabels,
    context.remote?.userId ?? null,
  );
  const repo = match?.field === "Repository" ? undefined : item.linkedRepos[0];
  const provenance = historyRowProvenance(item);
  const teamId = item.teamId ?? null;
  const parts: { key: string; node: ReactNode }[] = [];
  const say = (key: string, text: string, tone: "muted" | "error") =>
    parts.push({
      key,
      node: (
        <AppText
          kind="footnote"
          tone={tone}
          numberOfLines={1}
          style={styles.part}
        >
          {text}
        </AppText>
      ),
    });
  if (match) say("match", `${match.field} ${match.text}`, "muted");
  if (label)
    parts.push({
      key: "label",
      node: (
        <View style={styles.label}>
          <LabelDot color={label.label.color} />
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            style={styles.part}
          >
            {label.others
              ? `${label.label.name} +${label.others}`
              : label.label.name}
          </AppText>
        </View>
      ),
    });
  if (repo)
    say(
      "repo",
      item.linkedRepos.length > 1
        ? `${historyRepoName(repo)} +${item.linkedRepos.length - 1}`
        : historyRepoName(repo),
      "muted",
    );
  if (teamId !== null) say("team", context.teamName(teamId), "muted");
  else if (item.ownership === "shared") say("shared", "Shared", "muted");
  if (provenance)
    say(
      "copy",
      historyRowProvenanceLabel(provenance),
      provenance === "preserved-orphan" ? "error" : "muted",
    );
  if (!parts.length) return null;
  return (
    <View style={styles.details}>
      {parts.map(({ key, node }, index) => (
        <Fragment key={key}>
          {index > 0 && (
            <AppText kind="footnote" tone="muted">
              ·
            </AppText>
          )}
          {node}
        </Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 58,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  icon: { width: 24, alignItems: "center" },
  words: { flex: 1, gap: 2 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  title: { flexShrink: 1 },
  mark: { borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1 },
  match: { borderRadius: 3 },
  details: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    overflow: "hidden",
  },
  part: { flexShrink: 1 },
  label: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
  },
  time: { fontVariant: ["tabular-nums"] },
});
