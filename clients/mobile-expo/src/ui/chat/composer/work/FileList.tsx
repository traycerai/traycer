import { memo, useCallback, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Switch, View } from "react-native";
import { artifactOperationVerb } from "@/lib/chat/artifact-operation-verb";
import {
  type ArtifactFolderBundle,
  distinctArtifactCount,
  groupArtifactFolderChanges,
} from "@/lib/chat/artifact-folder-bundles";
import {
  accumulatedDiffTotals,
  type AccumulatedChangeRow,
} from "@/lib/chat/accumulated-change-rows";
import type { DiffLineCounts } from "@/lib/file-change-diff-hunks";
import { getBasename } from "@/lib/path/cross-platform-path";
import { useAppearance } from "../../../appearance";
import {
  AppText,
  Chip,
  ContextMenu,
  haptic,
  PrimaryButton,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  toast,
} from "../../../parts";
import { PatchScreen } from "../../../resources/diff/PatchScreen";
import { FileIcon } from "../../../resources/files/FileIcon";
import { useNavigator } from "../../../shell/navigator";
import { useChatState, useSession } from "../../segments/cards/session";
import { useCarryTranscript, useTranscript } from "../../segments/context";
import { changeVerb, Counts } from "../../segments/work/FileChange";
import { readChange, revert, reverting, revertRefusal } from "./changes";
import type { ChangedFiles, WorkPlace } from "./data";
import { ReviewChanges } from "./ReviewChanges";

const LOADING = "Still loading the full list of changes.";

/** One row: a file, or an artifact that stands for its changed files. */
interface Line {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly counts: DiffLineCounts;
  /** The artifact to open in place of a diff. */
  readonly artifactId: string | null;
  readonly change: AccumulatedChangeRow | null;
  /** The artifact's changed files, listed under it when it is opened out. */
  readonly files: readonly Line[] | null;
  /** Listed under its artifact. */
  readonly inner: boolean;
  readonly paths: readonly string[];
  readonly undoable: boolean;
}

function folderOf(path: string): string {
  const name = getBasename(path);
  return path.slice(0, Math.max(0, path.length - name.length - 1));
}

function bundleLine(
  group: ArtifactFolderBundle<AccumulatedChangeRow>,
  changes: readonly AccumulatedChangeRow[],
): Line {
  return {
    key: `artifact:${group.artifactId}`,
    title: group.title ?? "Untitled artifact",
    detail: `${artifactOperationVerb(group.operation)}, ${changes.length} ${changes.length === 1 ? "file" : "files"}`,
    counts: accumulatedDiffTotals(changes),
    artifactId: group.operation === "delete" ? null : group.artifactId,
    change: null,
    files: group.members.map(({ item, label }) => ({
      key: item.filePath,
      title: label,
      detail: item.operation === "edit" ? "" : changeVerb(item.operation),
      counts: item.counts ?? { additions: 0, deletions: 0 },
      artifactId: null,
      change: item,
      files: null,
      inner: true,
      paths: [item.filePath],
      undoable: item.undoable,
    })),
    inner: false,
    paths: changes.map(({ filePath }) => filePath),
    undoable: changes.some(({ undoable }) => undoable),
  };
}

function fileLine(item: AccumulatedChangeRow): Line {
  const { artifact, filePath, operation } = item;
  return {
    key: filePath,
    title:
      artifact === null
        ? getBasename(filePath)
        : (artifact.title ?? "Untitled artifact"),
    detail:
      artifact === null
        ? operation === "edit"
          ? folderOf(filePath)
          : `${changeVerb(operation)} · ${folderOf(filePath)}`
        : artifactOperationVerb(operation),
    counts: item.counts ?? { additions: 0, deletions: 0 },
    artifactId:
      artifact === null || operation === "delete" ? null : artifact.artifactId,
    change: item,
    files: null,
    inner: false,
    paths: [filePath],
    undoable: item.undoable,
  };
}

/** The line of a change, or of a bundle by its first, while neither changes. */
const drawn = new WeakMap<
  AccumulatedChangeRow,
  { readonly changes: readonly AccumulatedChangeRow[]; readonly line: Line }
>();

function linesOf(rows: readonly AccumulatedChangeRow[]): readonly Line[] {
  return groupArtifactFolderChanges(rows, (row) => row.artifact).map(
    (group): Line => {
      const changes =
        group.kind === "bundle"
          ? group.members.map(({ item }) => item)
          : [group.item];
      const last = drawn.get(changes[0]);
      if (
        last !== undefined &&
        last.changes.length === changes.length &&
        last.changes.every((change, index) => change === changes[index])
      )
        return last.line;
      const line =
        group.kind === "bundle"
          ? bundleLine(group, changes)
          : fileLine(group.item);
      drawn.set(changes[0], { changes, line });
      return line;
    },
  );
}

/** Every file the chat changed, each with its diff and a way back. */
export function FileList({
  place,
  files,
}: {
  place: WorkPlace;
  files: ChangedFiles;
}) {
  const { computer, noun } = place;
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const { openArtifact, thread } = useTranscript();
  const session = useSession();
  const refusal = useChatState(
    session,
    (state) => revertRefusal(state, noun),
    "Wait for the chat to load.",
  );
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const grouped = useMemo(() => linesOf(files.rows), [files.rows]);
  const lines = useMemo(
    () =>
      grouped.flatMap((line) =>
        line.files !== null && opened.has(line.key)
          ? [line, ...line.files]
          : [line],
      ),
    [grouped, opened],
  );
  const toggle = useCallback(
    ({ key }: Line) =>
      setOpened((now) => {
        const next = new Set(now);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  const readable = useMemo(
    () => files.rows.filter((row) => row.hasContents),
    [files.rows],
  );

  const open = useCallback(
    (line: Line) => {
      const { artifactId, change } = line;
      if (artifactId !== null) {
        navigator.dismissAll();
        openArtifact(artifactId);
      } else if (change === null || !change.hasContents || session === null)
        toast({ message: "There is no diff to show for this change." });
      else
        navigator.push({
          title: getBasename(change.filePath),
          render: () => (
            <PatchScreen
              path={change.filePath}
              load={async () => ({
                patch: await readChange(computer, session, change),
                truncated: false,
              })}
            />
          ),
        });
    },
    [navigator, openArtifact, computer, session],
  );
  const undo = useCallback(
    (line: Line) => {
      const why = !line.undoable
        ? "This change cannot be reverted."
        : line.files !== null && !files.complete
          ? LOADING
          : refusal;
      if (why !== null) {
        haptic("warning");
        toast({ message: why });
        return;
      }
      void revert(thread(), line.paths, true);
    },
    [refusal, files.complete, thread],
  );
  const undoAll = () => {
    const undoable = files.rows.filter((row) => row.undoable);
    const why =
      refusal ??
      (undoable.length > 0
        ? null
        : files.complete
          ? "Nothing here can be reverted."
          : LOADING);
    if (why !== null) {
      haptic("warning");
      toast({ message: why });
      return;
    }
    navigator.present({
      title: "Undo all changes?",
      detents: "fit",
      render: () =>
        carry(
          <UndoAll
            noun={noun}
            artifacts={files.complete ? distinctArtifactCount(undoable) : null}
          />,
        ),
    });
  };
  const review = () => {
    if (session === null) return;
    if (!files.complete) {
      toast({ message: LOADING });
      return;
    }
    navigator.push({
      title: "All changes",
      render: () => (
        <ReviewChanges computer={computer} session={session} rows={readable} />
      ),
    });
  };
  return (
    <FlatList
      data={lines}
      keyExtractor={(line) => line.key}
      renderItem={({ item }) => (
        <FileRow
          line={item}
          opened={opened.has(item.key)}
          toggle={toggle}
          open={open}
          undo={undo}
        />
      )}
      ListHeaderComponent={
        <View style={styles.actions}>
          {readable.length > 0 && (
            <Chip
              label="Review all"
              symbol="doc.text.magnifyingglass"
              onPress={review}
            />
          )}
          <Chip
            label="Undo all"
            symbol="arrow.uturn.backward"
            onPress={undoAll}
          />
        </View>
      }
      ListFooterComponent={
        files.count > files.rows.length ? (
          <AppText kind="footnote" tone="muted" style={styles.footer}>
            {LOADING}
          </AppText>
        ) : undefined
      }
      initialNumToRender={14}
      windowSize={7}
      contentContainerStyle={styles.list}
    />
  );
}

const FileRow = memo(function FileRow({
  line,
  opened,
  toggle,
  open,
  undo,
}: {
  line: Line;
  /** The artifact's files are listed under it. */
  opened: boolean;
  toggle: (line: Line) => void;
  open: (line: Line) => void;
  undo: (line: Line) => void;
}) {
  const { colors } = useAppearance();
  const { counts, detail, title } = line;
  const swipe = [
    {
      title: "Undo",
      symbol: "arrow.uturn.backward",
      destructive: true,
      onPress: () => undo(line),
    },
  ] as const;
  return (
    <SwipeRow trailing={swipe}>
      <ContextMenu
        items={[
          {
            title: line.artifactId === null ? "Show Diff" : "Open",
            symbol: "doc.text",
            onPress: () => open(line),
          },
          ...(line.files === null
            ? []
            : [
                {
                  title: opened ? "Hide Changed Files" : "Show Changed Files",
                  symbol: "list.bullet" as const,
                  onPress: () => toggle(line),
                },
              ]),
          {
            title: "Undo Changes",
            symbol: "arrow.uturn.backward",
            destructive: true,
            onPress: () => undo(line),
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${detail}, ${counts.additions} added, ${counts.deletions} removed`}
          {...swipeAccessibility(swipe)}
          onPress={() => open(line)}
          style={({ pressed }) => [
            styles.row,
            line.inner && styles.inner,
            { backgroundColor: pressed ? colors.selected : colors.background },
          ]}
        >
          {line.change !== null &&
          (line.inner || line.change.artifact === null) ? (
            <FileIcon path={line.change.filePath} size={20} />
          ) : (
            <Symbol name="doc.richtext" size={18} color={colors.muted} />
          )}
          <View style={styles.words}>
            <AppText kind="subhead" weight="500" numberOfLines={1}>
              {title}
            </AppText>
            {detail !== "" && (
              <AppText
                kind="caption"
                tone="muted"
                numberOfLines={1}
                ellipsizeMode="head"
              >
                {detail}
              </AppText>
            )}
          </View>
          <Counts additions={counts.additions} deletions={counts.deletions} />
          {line.files !== null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                opened ? "Hide changed files" : "Show changed files"
              }
              accessibilityState={{ expanded: opened }}
              hitSlop={14}
              onPress={() => toggle(line)}
            >
              <Symbol
                name={opened ? "chevron.down" : "chevron.right"}
                size={13}
                color={colors.muted}
              />
            </Pressable>
          )}
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
});

function UndoAll({
  noun,
  artifacts,
}: {
  noun: string;
  /** How many artifacts would go back too. Null when it can't be told. */
  artifacts: number | null;
}) {
  const navigator = useNavigator();
  const { thread } = useTranscript();
  const session = useSession();
  const refusal = useChatState(
    session,
    (state) => revertRefusal(state, noun),
    "Wait for the chat to load.",
  );
  const busy = useChatState(session, reverting, false);
  const [withArtifacts, setWithArtifacts] = useState(true);
  return (
    <View style={styles.sheet}>
      <AppText kind="subhead" tone="muted">
        {`This reverts every changed file to the snapshot from the first time it was edited by this ${noun}.`}
      </AppText>
      {artifacts !== 0 && (
        <View style={styles.choice}>
          <AppText kind="body" style={styles.words}>
            {artifacts === null
              ? "Also revert artifacts"
              : `Also revert ${artifacts} ${artifacts === 1 ? "artifact" : "artifacts"}`}
          </AppText>
          <Switch
            value={withArtifacts}
            onValueChange={setWithArtifacts}
            disabled={busy}
          />
        </View>
      )}
      <PrimaryButton
        kind="destructive"
        label="Undo all"
        busy={busy}
        disabled={refusal !== null}
        onPress={() =>
          void revert(thread(), null, withArtifacts).then((done) => {
            if (done) navigator.back();
          })
        }
      />
      {refusal !== null && !busy && (
        <AppText kind="footnote" tone="muted">
          {refusal}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 40 },
  actions: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  footer: { textAlign: "center", padding: 16 },
  row: {
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 7,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  inner: { paddingLeft: 40 },
  words: { flex: 1 },
  sheet: { padding: 16, gap: 16 },
  choice: { flexDirection: "row", alignItems: "center", gap: 12 },
});
