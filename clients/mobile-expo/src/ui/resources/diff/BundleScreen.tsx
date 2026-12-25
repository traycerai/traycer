import { BUNDLE_INLINE_LINE_THRESHOLD } from "@/lib/git/bundle-thresholds";
import {
  gitBundleGroupLabel,
  gitImageDiffRevisionKey,
} from "@/lib/git/git-diff-tile";
import {
  buildGitFileRowMetadata,
  gitChangedFileBelongsToBundleGroup,
} from "@/lib/git/panel-file-rendering";
import { getBasename } from "@/lib/path/cross-platform-path";
import type { GitDiffBundleGroup } from "@/stores/epics/canvas/types";
import type { GitChangedFile } from "@traycer/protocol/host/git-schemas";
import { useMemo } from "react";
import { EmptyState } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { FileScreen, pathItems } from "../files/FileScreen";
import { useDiffPreferences } from "../files/preferences";
import { labStress } from "../lab-stress";
import type { Live } from "../read";
import type { BundleEntry, DiffSource } from "./bundle-diffs";
import {
  DiffBundle,
  FileHead,
  Note,
  useDiffBundle,
  type DiffKind,
} from "./DiffBundle";
import {
  emptyReason,
  FileDiffScreen,
  Stats,
  useChanges,
  type ChangeSeed,
} from "./FileDiffScreen";
import { BinaryChange, changeKind, DocumentChange, ImageDiff } from "./Media";
import { DIFFS_PER_READ, readDiff, readDiffs, readNewSide } from "./read-diff";
import { useDiffMenu } from "./useDiffMenu";
import { useLineEdit } from "./useLineEdit";

const IMAGE_HEIGHT = 240;

function kindOf(file: GitChangedFile): DiffKind {
  if (changeKind(file) !== "text") return "binary";
  return file.insertions + file.deletions > BUNDLE_INLINE_LINE_THRESHOLD
    ? "large"
    : "text";
}

function gitDiffs(
  remote: Live | null,
  runningDir: string,
  headSha: string,
  ignoreWhitespace: boolean,
): DiffSource<GitChangedFile> {
  return {
    keyOf: (file) => `${file.stage}:${file.path}`,
    pathOf: (file) => file.path,
    revisionOf: (file) =>
      `${ignoreWhitespace}:${gitImageDiffRevisionKey(file, headSha)}`,
    pageSize: DIFFS_PER_READ,
    read: (files, full) =>
      remote && files.length > 1
        ? readDiffs(remote, runningDir, files, ignoreWhitespace)
        : Promise.all(
            files.map((file) =>
              readDiff(remote, runningDir, file, ignoreWhitespace, full),
            ),
          ),
    readNewSide:
      remote || labStress
        ? (file) => readNewSide(remote, runningDir, file)
        : null,
  };
}

/** Every changed file of one group, one after another. */
export function BundleScreen({
  remote,
  runningDir,
  group,
  seed,
}: {
  remote: Live | null;
  runningDir: string;
  group: GitDiffBundleGroup;
  seed: ChangeSeed;
}) {
  const navigator = useNavigator();
  const { changes, error, refresh } = useChanges(remote, runningDir, seed);
  const { headSha } = changes;
  const [{ ignoreWhitespace }] = useDiffPreferences();
  const viewMenu = useDiffMenu();
  const files = useMemo(
    () =>
      changes.files.filter((file) =>
        gitChangedFileBelongsToBundleGroup(file, group),
      ),
    [changes.files, group],
  );
  const source = useMemo(
    () => gitDiffs(remote, runningDir, headSha, ignoreWhitespace),
    [remote, runningDir, headSha, ignoreWhitespace],
  );
  const bundle = useDiffBundle({ files, source, kindOf });
  const tapOf = useLineEdit(remote, runningDir);

  function openDiff(file: GitChangedFile) {
    navigator.push({
      title: getBasename(file.path),
      render: () => (
        <FileDiffScreen
          remote={remote}
          runningDir={runningDir}
          filePath={file.path}
          stage={file.stage}
          seed={changes}
        />
      ),
    });
  }
  function openFile(file: GitChangedFile) {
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
    });
  }
  function again() {
    refresh();
    bundle.restart();
  }
  function body(file: GitChangedFile, entry: BundleEntry | undefined) {
    const kind = changeKind(file);
    if (kind === "image" && (remote || labStress))
      return (
        <ImageDiff
          remote={remote}
          runningDir={runningDir}
          file={file}
          headSha={headSha}
          height={IMAGE_HEIGHT}
        />
      );
    if (kind === "document")
      return (
        <DocumentChange remote={remote} runningDir={runningDir} file={file} />
      );
    if (kind !== "text" || entry?.diff?.isBinary)
      return <BinaryChange file={file} />;
    if (kindOf(file) === "large")
      return (
        <Note
          text="Large diff"
          tone="muted"
          action={{ label: "Open Diff", onPress: () => openDiff(file) }}
        />
      );
    if (entry?.diff?.truncatedAfter === null && entry.error === null)
      return <Note text={emptyReason(file)} tone="muted" action={null} />;
    return null;
  }

  useBar({
    title: gitBundleGroupLabel(group),
    right: [
      {
        label: "Diff options",
        symbol: "ellipsis",
        menu: [
          ...bundle.menu,
          { title: "Refresh", symbol: "arrow.clockwise", onPress: again },
          { title: "", inline: true, children: viewMenu },
        ],
      },
    ],
  });

  if (error !== null)
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load these changes"
        detail={error}
      />
    );
  if (files.length === 0)
    return <EmptyState symbol="checkmark.circle" title="No changes" />;
  return (
    <DiffBundle
      bundle={bundle}
      header={null}
      head={(file, collapsed, found) => {
        const { directoryName, statusLabel } = buildGitFileRowMetadata(file);
        return (
          <FileHead
            path={file.path}
            detail={directoryName}
            label={`${file.path}, ${statusLabel}`}
            collapsed={collapsed}
            found={found}
            onToggle={() => bundle.toggle(file)}
            trailing={
              <Stats insertions={file.insertions} deletions={file.deletions} />
            }
            menu={[
              {
                title: "Open Diff",
                symbol: "plus.forwardslash.minus",
                onPress: () => openDiff(file),
              },
              {
                title: "Open File",
                symbol: "doc.text",
                disabled: file.status === "deleted",
                onPress: () => openFile(file),
              },
              ...pathItems(runningDir, file.path),
            ]}
          />
        );
      }}
      body={body}
      tapOf={tapOf}
      onRefresh={again}
    />
  );
}
