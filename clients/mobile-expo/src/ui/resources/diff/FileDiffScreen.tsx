import { isSvgAssetPath } from "@/lib/assets/image-extension-allowlist";
import {
  gitImageDiffRevisionKey,
  gitStageLabel,
} from "@/lib/git/git-diff-tile";
import { getBasename, getDirname } from "@/lib/path/cross-platform-path";
import type {
  GitChangedFile,
  GitStage,
} from "@traycer/protocol/host/git-schemas";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { AppText, EmptyState, SkeletonRows, toast } from "../../parts";
import { useBar, type MenuItem } from "../../shell/bar";
import { pathItems } from "../files/FileScreen";
import { FindBar, useFindIn, type Find } from "../files/FindBar";
import {
  noStatus,
  openGitStatus,
  type GitSnapshot,
  type GitStatus,
  type GitStatusConnection,
} from "../files/git-status";
import type { LineTap } from "../files/CodeView";
import { useConnection } from "../files/live";
import { errorText, useLoad } from "../files/load";
import { useDiffPreferences } from "../files/preferences";
import { labStress } from "../lab-stress";
import type { Live } from "../read";
import { DiffList, rowText } from "./DiffRows";
import { fillGaps, type DiffLine, type HunkLine } from "./lines";
import { BinaryChange, changeKind, DocumentChange, ImageDiff } from "./Media";
import { readDiff, readNewSide, recentDiffs, type FileDiff } from "./read-diff";
import { Truncated } from "./Truncated";
import { useDiffMenu } from "./useDiffMenu";
import { useLineEdit } from "./useLineEdit";

/** What the list a diff was opened from knew, shown until the screen's own answer. */
export type ChangeSeed = Pick<GitSnapshot, "files" | "headSha" | "branch">;

export function useChanges(
  remote: Live | null,
  runningDir: string,
  seed: ChangeSeed,
) {
  const { value, connection } = useConnection<GitStatus, GitStatusConnection>({
    remote,
    subject: runningDir,
    initial: noStatus,
    open: (source, emit) => openGitStatus(source, runningDir, emit),
  });
  const changes: ChangeSeed = value.snapshot ?? seed;
  return {
    changes,
    error: value.snapshot === null ? value.error : null,
    refresh: useCallback(() => connection?.refresh(), [connection]),
  };
}

/** The changes to one file, kept up to date while the screen is in front. */
export function FileDiffScreen({
  remote,
  runningDir,
  filePath,
  stage,
  seed,
}: {
  remote: Live | null;
  runningDir: string;
  filePath: string;
  stage: GitStage;
  seed: ChangeSeed;
}) {
  const { changes, error, refresh } = useChanges(remote, runningDir, seed);
  const [showSource, setShowSource] = useState(false);
  const file = changes.files.find(
    (item) => item.path === filePath && item.stage === stage,
  );
  const kind = file ? changeKind(file) : null;
  const svg = !!file && isSvgAssetPath(file.path) && !file.isBinary;
  const base: MenuItem[] = [
    ...(svg && kind === "image"
      ? [
          {
            title: showSource ? "Show Image" : "Show Source",
            symbol: showSource
              ? ("photo" as const)
              : ("chevron.left.forwardslash.chevron.right" as const),
            onPress: () => setShowSource(!showSource),
          },
        ]
      : []),
    ...pathItems(runningDir, filePath),
  ];
  const place = [
    getDirname(filePath) || "Repository root",
    gitStageLabel(stage),
    changes.branch ?? changes.headSha.slice(0, 7),
  ].join(" · ");
  const strip = (
    <Strip
      place={place}
      insertions={file?.insertions ?? 0}
      deletions={file?.deletions ?? 0}
    />
  );
  if (file && (kind === "text" || (kind === "image" && showSource)))
    return (
      <TextDiff
        remote={remote}
        runningDir={runningDir}
        file={file}
        headSha={changes.headSha}
        strip={strip}
        items={base}
        refresh={refresh}
      />
    );
  return (
    <Still
      title={getBasename(filePath)}
      items={[
        { title: "Refresh", symbol: "arrow.clockwise", onPress: refresh },
        ...base,
      ]}
    >
      {error !== null ? (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Couldn’t load this diff"
          detail={error}
        />
      ) : !file ? (
        <EmptyState
          symbol="checkmark.circle"
          title="No longer changed"
          detail={filePath}
        />
      ) : (
        <ScrollView contentInsetAdjustmentBehavior="automatic">
          {strip}
          {kind === "image" && (remote || labStress) ? (
            <ImageDiff
              remote={remote}
              runningDir={runningDir}
              file={file}
              headSha={changes.headSha}
              height={360}
            />
          ) : kind === "document" ? (
            <DocumentChange
              remote={remote}
              runningDir={runningDir}
              file={file}
            />
          ) : (
            <BinaryChange file={file} />
          )}
        </ScrollView>
      )}
    </Still>
  );
}

function Still({
  title,
  items,
  children,
}: {
  title: string;
  items: readonly MenuItem[];
  children: ReactNode;
}) {
  useBar({
    title,
    right: [{ label: "Diff options", symbol: "ellipsis", menu: items }],
  });
  return children;
}

function Strip({
  place,
  insertions,
  deletions,
}: {
  place: string;
  insertions: number;
  deletions: number;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.strip, { borderColor: colors.border }]}>
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        ellipsizeMode="head"
        style={common.fill}
      >
        {place}
      </AppText>
      <Stats insertions={insertions} deletions={deletions} />
    </View>
  );
}

export function Stats({
  insertions,
  deletions,
}: {
  insertions: number;
  deletions: number;
}) {
  if (insertions === 0 && deletions === 0) return null;
  return (
    <View
      accessible
      accessibilityLabel={`${insertions} added, ${deletions} deleted`}
      style={styles.stats}
    >
      {insertions > 0 && (
        <AppText kind="footnote" tone="success">{`+${insertions}`}</AppText>
      )}
      {deletions > 0 && (
        <AppText kind="footnote" tone="error">{`−${deletions}`}</AppText>
      )}
    </View>
  );
}

const noRows: readonly DiffLine[] = [];
const noGaps: ReadonlySet<number> = new Set();

/** Lines a patch leaves out, fetched on the first tap on a gap. */
export function useGaps({
  remote,
  runningDir,
  file,
  revision,
  diff,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
  revision: string;
  diff: FileDiff | null;
}): {
  rows: readonly DiffLine[];
  openGap: ((gap: HunkLine) => void) | null;
} {
  const [held, setHeld] = useState<{
    revision: string;
    lines: readonly string[];
    opened: ReadonlySet<number>;
  } | null>(null);
  const reading = useRef(false);
  const mine = held?.revision === revision ? held : null;
  const rows = useMemo(
    () =>
      diff === null
        ? noRows
        : fillGaps(diff.rows, mine?.lines ?? null, mine?.opened ?? noGaps),
    [diff, mine],
  );
  async function open(gap: HunkLine) {
    if (mine) {
      setHeld({ ...mine, opened: new Set(mine.opened).add(gap.after) });
      return;
    }
    if ((!remote && !labStress) || reading.current) return;
    reading.current = true;
    try {
      const lines = await readNewSide(remote, runningDir, file);
      setHeld({ revision, lines, opened: new Set([gap.after]) });
    } catch (error) {
      toast({
        message: errorText(error, "Couldn’t load the rest of this file."),
        tone: "error",
      });
    } finally {
      reading.current = false;
    }
  }
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  const openGap = useCallback((gap: HunkLine) => void latest.current(gap), []);
  const whole = diff !== null && diff.truncatedAfter === null;
  return { rows, openGap: (remote || labStress) && whole ? openGap : null };
}

function TextDiff({
  remote,
  runningDir,
  file,
  headSha,
  strip,
  items,
  refresh,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
  headSha: string;
  strip: ReactNode;
  items: readonly MenuItem[];
  refresh: () => void;
}) {
  const [{ ignoreWhitespace }] = useDiffPreferences();
  const [full, setFull] = useState(false);
  const revision = gitImageDiffRevisionKey(file, headSha);
  const { result, reload } = useLoad<FileDiff>({
    remote,
    subject: JSON.stringify([
      remote?.userId,
      remote?.hostId,
      runningDir,
      file.path,
      file.previousPath,
      file.stage,
      ignoreWhitespace,
      full,
    ]),
    revision,
    recent: recentDiffs,
    load: (source) =>
      readDiff(source, runningDir, file, ignoreWhitespace, full),
  });
  const diff = result.status === "ready" ? result.data : null;
  const { rows, openGap } = useGaps({
    remote,
    runningDir,
    file,
    revision,
    diff,
  });
  const find = useFindIn(useCallback(() => rows.map(rowText), [rows]));
  const menu = useDiffMenu();
  const edit = useLineEdit(remote, runningDir);
  const onLine = useMemo(() => edit(file), [edit, file]);
  function again() {
    refresh();
    reload();
  }
  useBar({
    title: getBasename(file.path),
    right: [
      {
        label: "Diff options",
        symbol: "ellipsis",
        menu: [
          {
            title: "Find in Diff",
            symbol: "magnifyingglass",
            disabled: rows.length === 0,
            onPress: find.start,
          },
          { title: "Refresh", symbol: "arrow.clockwise", onPress: again },
          { title: "", inline: true, children: menu },
          { title: "", inline: true, children: items },
        ],
      },
    ],
  });
  return (
    <View style={common.fill}>
      {strip}
      {diff?.truncatedAfter != null && (
        <Truncated
          bytes={diff.truncatedAfter}
          onLoadFull={() => setFull(true)}
        />
      )}
      {result.status === "loading" ? (
        <SkeletonRows count={12} />
      ) : result.status === "error" ? (
        <EmptyState
          symbol="exclamationmark.triangle"
          title="Couldn’t load this diff"
          detail={result.message}
          action={{ label: "Retry", onPress: again }}
        />
      ) : result.data.isBinary ? (
        <BinaryChange file={file} />
      ) : (
        <Lines
          file={file}
          rows={rows}
          find={find}
          openGap={openGap}
          onLine={onLine}
          again={again}
        />
      )}
      <FindBar find={find} label="Find in diff" note={null} />
    </View>
  );
}

function Lines({
  file,
  rows,
  find,
  openGap,
  onLine,
  again,
}: {
  file: GitChangedFile;
  rows: readonly DiffLine[];
  find: Find;
  openGap: ((gap: HunkLine) => void) | null;
  onLine: LineTap | null;
  again: () => void;
}) {
  if (rows.length === 0)
    return (
      <EmptyState
        symbol="plus.forwardslash.minus"
        title={emptyReason(file)}
        detail={
          file.previousPath !== null && file.previousPath !== file.path
            ? `from ${file.previousPath}`
            : undefined
        }
      />
    );
  return (
    <DiffList
      rows={rows}
      path={file.path}
      find={find}
      header={null}
      onOpenGap={openGap}
      onLine={onLine}
      onRefresh={again}
    />
  );
}

export function emptyReason(file: GitChangedFile) {
  if (file.status === "renamed") return "Renamed without changes";
  if (file.status === "copied") return "Copied without changes";
  return file.sizeBytes === 0 ? "Empty file" : "No changed lines";
}

const styles = StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 36,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  stats: { flexDirection: "row", gap: 6 },
});
