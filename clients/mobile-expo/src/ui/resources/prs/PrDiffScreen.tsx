import { isPrLocalDiffLargeFile } from "@/lib/pr/pr-local-diff-large-file";
import { prLocalDiffFileKey } from "@/lib/pr/pr-local-diff-file-key";
import { getBasename, getDirname } from "@/lib/path/cross-platform-path";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { openInBrowser } from "../../chat/markdown/host";
import { AppText, EmptyState, SkeletonRows } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import type { BundleEntry } from "../diff/bundle-diffs";
import {
  DiffBundle,
  FileHead,
  Note,
  useDiffBundle,
  type DiffKind,
} from "../diff/DiffBundle";
import { Stats } from "../diff/FileDiffScreen";
import { useDiffMenu } from "../diff/useDiffMenu";
import { FileScreen, pathItems } from "../files/FileScreen";
import { Recent, useLoad } from "../files/load";
import { useDiffPreferences } from "../files/preferences";
import type { Live } from "../read";
import {
  localTarget,
  prDiffs,
  readRange,
  unavailableText,
  type PrFile,
  type PrRange,
} from "./local-diff";
import { Banner } from "./look";
import { usePrDetail, type PrAddress } from "./streams";

const recentRanges = new Recent<PrRange>(6);
const noFiles: readonly PrFile[] = [];
/** The checkout may be at another commit, so its lines aren't edited here. */
const noTap = () => null;

/**
 * A pull request's changes, read from the checkout on the computer. The range
 * follows the pull request, so a force-push shows what it is now.
 */
export function PrDiffScreen({
  remote,
  task,
  place,
  path,
}: {
  remote: Live | null;
  task: TaskRef;
  place: PrAddress;
  /** Shows one file. Null shows all of them. */
  path: string | null;
}) {
  const navigator = useNavigator();
  const { data, error, refresh } = usePrDetail(remote, task, place);
  const core = data?.core ?? null;
  const url = core?.prUrl ?? null;
  const [{ ignoreWhitespace }] = useDiffPreferences();
  const viewMenu = useDiffMenu();
  const asked =
    core === null ? null : JSON.stringify(localTarget(core, task.id));
  const target = useMemo(
    () => (core === null ? null : localTarget(core, task.id)),
    [asked],
  );
  const { result, reload } = useLoad<PrRange | null>({
    remote,
    subject: JSON.stringify([
      remote?.userId,
      remote?.hostId,
      asked,
      ignoreWhitespace,
    ]),
    revision: 0,
    recent: asked === null ? null : recentRanges,
    load: (source) =>
      asked === null
        ? Promise.resolve(null)
        : readRange(source, target, ignoreWhitespace),
  });
  const answer = result.status === "ready" ? result.data : null;
  const range = answer?.kind === "range" ? answer : null;

  // The checkout can move under the range. One new read of each range finds
  // out, and a range that keeps failing is not asked for again.
  const recovered = useRef<string | null>(null);
  const moved = useCallback(() => {
    const key = range?.key ?? null;
    if (key === null || recovered.current === key) return;
    recovered.current = key;
    reload();
  }, [range?.key]);
  const source = useMemo(
    () =>
      prDiffs({
        remote,
        target,
        range: range ?? emptyRange,
        ignoreWhitespace,
        onMoved: moved,
      }),
    [remote, target, range, ignoreWhitespace, moved],
  );
  const files = useMemo(() => {
    const all = range?.files ?? noFiles;
    return path === null ? all : all.filter((file) => file.path === path);
  }, [range, path]);
  const [wanted, setWanted] = useState<ReadonlySet<string>>(new Set());
  const kindOf = useCallback(
    (file: PrFile): DiffKind => {
      if (file.isBinary) return "binary";
      return isPrLocalDiffLargeFile(file) &&
        !wanted.has(prLocalDiffFileKey(file))
        ? "large"
        : "text";
    },
    [wanted],
  );
  const bundle = useDiffBundle({ files, source, kindOf });
  const { diffs } = bundle;
  useEffect(() => {
    if (range !== null) diffs.forgetErrors();
  }, [diffs, range]);

  function again() {
    recovered.current = null;
    refresh();
    reload();
  }
  const count = files.length;
  useBar({
    title: path === null ? `#${place.prNumber} · Diff` : getBasename(path),
    right: [
      {
        label: "Diff options",
        symbol: "ellipsis",
        menu: [
          ...bundle.menu,
          { title: "Refresh", symbol: "arrow.clockwise", onPress: again },
          { title: "", inline: true, children: viewMenu },
          {
            title: "View on GitHub",
            symbol: "safari",
            disabled: url === null,
            onPress: () => {
              if (url !== null) openInBrowser(`${url}/files`);
            },
          },
        ],
      },
    ],
  });

  const github = url
    ? {
        label: "View the full diff on GitHub",
        onPress: () => openInBrowser(`${url}/files`),
      }
    : undefined;
  if (core === null && error !== null)
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load this pull request"
        detail={error}
        action={{ label: "Retry", onPress: again }}
      />
    );
  if (result.status === "error")
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load this diff"
        detail={result.message}
        action={{ label: "Retry", onPress: again }}
      />
    );
  if (answer === null) return <SkeletonRows count={12} />;
  if (answer.kind === "unavailable")
    return (
      <EmptyState
        symbol="doc.questionmark"
        title="No local diff"
        detail={unavailableText[answer.reason]}
        action={github}
      />
    );
  if (count === 0)
    return (
      <EmptyState
        symbol="checkmark.circle"
        title="No file changes"
        detail={
          path === null
            ? "This range has no file changes in the local checkout."
            : "The local checkout has no change to this file."
        }
        action={github}
      />
    );

  function body(file: PrFile, entry: BundleEntry | undefined) {
    if (file.isBinary || entry?.diff?.isBinary)
      return (
        <Note
          text="Binary file. No text diff to show."
          tone="muted"
          action={null}
        />
      );
    if (kindOf(file) === "large")
      return (
        <Note
          text="Large diff"
          tone="muted"
          action={{
            label: "Load Diff",
            onPress: () =>
              setWanted((held) => new Set(held).add(prLocalDiffFileKey(file))),
          }}
        />
      );
    return null;
  }

  const { runningDir } = answer;
  return (
    <DiffBundle
      bundle={bundle}
      header={
        <View>
          <AppText
            kind="caption"
            tone="muted"
            numberOfLines={1}
            ellipsizeMode="middle"
            style={styles.place}
          >
            {`${answer.baseRef} … ${core?.headRefName ?? "head"} · ${count} ${count === 1 ? "file" : "files"}`}
          </AppText>
          {answer.isStale && (
            <Banner tone="notice" title={null}>
              {`This is your local checkout at ${answer.headOid.slice(0, 7)}. GitHub is at a different commit, so changes you haven’t pulled or pushed will not match.`}
            </Banner>
          )}
        </View>
      }
      head={(file, collapsed, found) => (
        <FileHead
          path={file.path}
          detail={
            file.previousPath === null
              ? getDirname(file.path)
              : `from ${file.previousPath}`
          }
          label={`${file.path}, ${file.status}`}
          collapsed={collapsed}
          found={found}
          onToggle={() => bundle.toggle(file)}
          trailing={
            <Stats
              insertions={file.insertions ?? 0}
              deletions={file.deletions ?? 0}
            />
          }
          menu={
            runningDir === null
              ? []
              : [
                  {
                    title: "Open File",
                    symbol: "doc.text",
                    disabled: file.status === "deleted",
                    onPress: () =>
                      navigator.push({
                        title: getBasename(file.path),
                        render: () => (
                          <FileScreen
                            remote={remote}
                            workspacePath={runningDir}
                            filePath={file.path}
                            line={null}
                          />
                        ),
                      }),
                  },
                  ...pathItems(runningDir, file.path),
                ]
          }
        />
      )}
      body={body}
      tapOf={noTap}
      onRefresh={again}
    />
  );
}

const emptyRange: Extract<PrRange, { kind: "range" }> = {
  kind: "range",
  key: "",
  runningDir: null,
  baseRef: "",
  mergeBaseOid: "",
  headOid: "",
  isStale: false,
  files: noFiles,
  patches: null,
};

const styles = StyleSheet.create({
  place: { paddingHorizontal: 16, paddingVertical: 10 },
});
