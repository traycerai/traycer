import { memo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { worktreePrReferences } from "@/components/worktree/worktree-pr-metadata-model";
import {
  taskMergeRollupLabel,
  type TaskMergeRollup,
} from "@/lib/worktree/task-merge-rollup";
import { classifyWorktree } from "@traycer-clients/shared/worktree/classify-worktree";
import { useAppearance } from "../../../appearance";
import {
  AppText,
  ContextMenu,
  Dot,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  type SwipeAction,
  type Tone,
} from "../../../parts";
import { useGrouped } from "../../controls";
import { menuFor, type RowActions } from "./actions";
import {
  branchLabel,
  isChecking,
  plural,
  type Entry,
  type WorktreeRow,
} from "./model";
import { StatePill, stateLabel, useAgo } from "./parts";

export type Submodule = Entry["submodules"][number];

/** Submodule commits that go away with the worktree. */
export function unmergedSubmodules(entry: Entry): readonly Submodule[] {
  return entry.submodules.filter(
    (submodule) =>
      submodule.prState === "none" &&
      !submodule.mergedIntoDefault &&
      !submodule.atPinnedCommit,
  );
}

export function submoduleLabel(submodule: Submodule): string {
  const { unmergedCommitCount: count, repoIdentifier } = submodule;
  return `${repoIdentifier.repo} · ${
    count !== null && count >= 1
      ? plural(count, "unmerged commit")
      : "unmerged commits"
  }`;
}

/** What git says about it, or why it says nothing yet. */
export function factsOf({ entry, check }: WorktreeRow): string {
  if (entry.resolvedAt !== null)
    return classifyWorktree(entry).nonPrFacts.join(" · ");
  return check === "unknown"
    ? "Couldn't verify this worktree with git. Refresh to retry, or delete it."
    : "Waiting for host verification…";
}

export interface TaskLine {
  readonly id: string;
  readonly title: string | null;
  readonly merged: string | null;
}

export function tasksOf(
  { entry }: WorktreeRow,
  titles: ReadonlyMap<string, string>,
  rollups: ReadonlyMap<string, TaskMergeRollup>,
): readonly TaskLine[] {
  return [...new Set(entry.owners.map((owner) => owner.epicId))].map((id) => {
    const rollup = rollups.get(id);
    const label = rollup === undefined ? null : taskMergeRollupLabel(rollup);
    return {
      id,
      title: titles.get(id) ?? null,
      merged: label === null ? null : `Task ${label}`,
    };
  });
}

function taskWords(tasks: readonly TaskLine[]): string {
  if (tasks.length === 0) return "Not used by any Task";
  const named = tasks.filter((task) => task.title !== null);
  return [
    ...named.map(({ title, merged }) =>
      [title, merged].filter(Boolean).join(" · "),
    ),
    ...(named.length < tasks.length ? ["Owner unresolved"] : []),
  ].join("\n");
}

export const prTones: Readonly<Record<"open" | "closed" | "merged", Tone>> = {
  open: "success",
  closed: "error",
  merged: "accent",
};

export interface RowProps {
  readonly row: WorktreeRow;
  readonly titles: ReadonlyMap<string, string>;
  readonly rollups: ReadonlyMap<string, TaskMergeRollup>;
  readonly editable: boolean;
  readonly deleting: boolean;
  /** Null outside select mode. */
  readonly picked: boolean | null;
  readonly selectable: boolean;
  readonly actions: RowActions;
  readonly onPress: (row: WorktreeRow) => void;
}

export const Worktree = memo(function Worktree({
  row,
  titles,
  rollups,
  editable,
  deleting,
  picked,
  selectable,
  actions,
  onPress,
}: RowProps) {
  const { colors } = useAppearance();
  const { card } = useGrouped();
  const { entry, known } = row;
  const shown = known ?? entry;
  const branch = branchLabel(entry);
  const facts = factsOf(row);
  const pulls = shown.resolvedAt === null ? [] : worktreePrReferences([shown]);
  const words = taskWords(tasksOf(row, titles, rollups));
  const selecting = picked !== null;
  const removable = editable && !deleting && !isChecking(row);
  const swipes: SwipeAction[] =
    selecting || !removable
      ? []
      : [
          {
            title: "Delete",
            symbol: "trash",
            destructive: true,
            onPress: () => actions.remove(row),
          },
        ];
  return (
    <SwipeRow trailing={swipes}>
      <ContextMenu
        items={
          selecting || deleting ? [] : menuFor(row, titles, editable, actions)
        }
      >
        <Pressable
          accessibilityRole={selecting ? "checkbox" : "button"}
          accessibilityLabel={[
            branch,
            deleting ? "Deleting" : stateLabel(row),
            facts,
            ...pulls.map((pull) => pull.ariaLabel),
            words,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{
            disabled: deleting || (selecting && !selectable),
            checked: picked ?? undefined,
          }}
          {...swipeAccessibility(swipes)}
          disabled={deleting || (selecting && !selectable)}
          onPress={() => onPress(row)}
          style={({ pressed }) => [
            styles.row,
            {
              backgroundColor: pressed ? colors.selected : card,
              borderColor: colors.border,
            },
          ]}
        >
          {selecting && (
            <Symbol
              name={picked ? "checkmark.circle.fill" : "circle"}
              size={22}
              color={picked ? colors.accent : colors.muted}
              style={!selectable && styles.faint}
            />
          )}
          <View style={[styles.words, deleting && styles.faint]}>
            <View style={styles.top}>
              <AppText kind="callout" weight="600" style={styles.grow}>
                {branch}
              </AppText>
              {deleting ? (
                <View style={styles.top}>
                  <AppText kind="footnote" tone="muted">
                    Deleting…
                  </AppText>
                  <ActivityIndicator size="small" color={colors.muted} />
                </View>
              ) : (
                <StatePill row={row} />
              )}
            </View>
            {facts.length > 0 && (
              <AppText kind="footnote" tone="muted">
                {facts}
              </AppText>
            )}
            {pulls.length > 0 && (
              <View style={styles.pulls}>
                {pulls.map((pull) => (
                  <View key={pull.key} style={styles.pull}>
                    <Dot tone={prTones[pull.state]} />
                    <AppText kind="footnote">{pull.label}</AppText>
                  </View>
                ))}
              </View>
            )}
            {shown.resolvedAt !== null &&
              unmergedSubmodules(shown).map((submodule) => (
                <AppText
                  key={`${submoduleLabel(submodule)}:${submodule.branch}`}
                  kind="footnote"
                  tone="muted"
                >
                  {submoduleLabel(submodule)}
                </AppText>
              ))}
            <AppText kind="footnote" tone="muted" numberOfLines={3}>
              {words}
            </AppText>
            {entry.resolvedAt !== null && entry.lastActivityAt !== null && (
              <LastActive at={entry.lastActivityAt} />
            )}
          </View>
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
}, sameRow);

function LastActive({ at }: { at: number }) {
  return (
    <AppText kind="footnote" tone="muted">
      {`Last active ${useAgo(at)}`}
    </AppText>
  );
}

/** The title and merge maps are rebuilt whole, so only this row's part counts. */
function sameRow(before: RowProps, after: RowProps): boolean {
  return (
    before.row === after.row &&
    before.editable === after.editable &&
    before.deleting === after.deleting &&
    before.picked === after.picked &&
    before.selectable === after.selectable &&
    before.actions === after.actions &&
    before.onPress === after.onPress &&
    taskWords(tasksOf(before.row, before.titles, before.rollups)) ===
      taskWords(tasksOf(after.row, after.titles, after.rollups))
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1, gap: 4 },
  top: { flexDirection: "row", alignItems: "center", gap: 10 },
  grow: { flex: 1 },
  pulls: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  pull: { flexDirection: "row", alignItems: "center", gap: 6 },
  faint: { opacity: 0.45 },
});
