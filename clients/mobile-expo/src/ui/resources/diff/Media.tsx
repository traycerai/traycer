import {
  DOCUMENT_ASSET_LABELS,
  documentAssetKindOf,
  isImageAssetPath,
} from "@/lib/assets/image-extension-allowlist";
import {
  gitImageDiffRevisionKey,
  gitImageDiffRouting,
  gitImageDiffSides,
  gitRoutesToDocumentDiffBlock,
} from "@/lib/git/git-diff-tile";
import { getBasename } from "@/lib/path/cross-platform-path";
import type { GitChangedFile } from "@traycer/protocol/host/git-schemas";
import { Image } from "expo-image";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, PrimaryButton, Symbol } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { loadAsset, loadSampleAsset, type Asset } from "../files/assets";
import { formatBytes, ImageView } from "../files/AssetView";
import { FileScreen } from "../files/FileScreen";
import { useLoad } from "../files/load";
import type { Live } from "../read";

/** What a changed file is shown as, before anything is fetched for it. */
export function changeKind(
  file: GitChangedFile,
): "image" | "document" | "binary" | "text" {
  if (gitImageDiffRouting(file).routeToImageDiff) return "image";
  if (gitRoutesToDocumentDiffBlock(file)) return "document";
  return file.isBinary ? "binary" : "text";
}

/** The picture before and after, side by side. A tap opens one to zoom. */
export function ImageDiff({
  remote,
  runningDir,
  file,
  headSha,
  height,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
  headSha: string;
  height: number;
}) {
  const { colors } = useAppearance();
  const { oldStage, newStage, conflicted } = gitImageDiffSides(file);
  const revision = gitImageDiffRevisionKey(file, headSha);
  const side = { remote, runningDir, file, revision };
  return (
    <View>
      {conflicted && (
        <AppText kind="footnote" tone="notice" style={styles.conflicted}>
          Conflicted
        </AppText>
      )}
      <View style={[styles.sides, { height }]}>
        <Side
          {...side}
          side="old"
          stage={oldStage}
          path={file.previousPath ?? file.path}
        />
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
        <Side {...side} side="new" stage={newStage} path={file.path} />
      </View>
    </View>
  );
}

function Side({
  remote,
  runningDir,
  file,
  revision,
  side,
  stage,
  path,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
  revision: string;
  side: "old" | "new";
  stage: "staged" | "unstaged" | null;
  path: string;
}) {
  if (stage === null)
    return (
      <Blank
        symbol={side === "old" ? "doc.badge.plus" : "trash"}
        text={side === "old" ? "Added" : "Deleted"}
      />
    );
  if (!isImageAssetPath(path))
    return <Blank symbol="doc" text={getBasename(path)} />;
  return (
    <Picture
      remote={remote}
      runningDir={runningDir}
      file={file}
      revision={revision}
      side={side}
      stage={stage}
    />
  );
}

function Picture({
  remote,
  runningDir,
  file,
  revision,
  side,
  stage,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
  revision: string;
  side: "old" | "new";
  stage: "staged" | "unstaged";
}) {
  const navigator = useNavigator();
  const { result } = useLoad<Asset>({
    remote,
    subject: JSON.stringify([runningDir, file.path, side, stage]),
    revision,
    recent: null,
    load: async (source) => {
      if (!source) return loadSampleAsset(file.path, side);
      return loadAsset(source, {
        kind: "git",
        runningDir,
        filePath: file.path,
        previousPath: file.previousPath,
        side,
        stage,
      });
    },
  });
  if (result.status === "loading")
    return (
      <View style={styles.side}>
        <ActivityIndicator />
      </View>
    );
  if (result.status === "error")
    return <Blank symbol="photo" text={result.message} />;
  const asset = result.data;
  const label = side === "old" ? "Before" : "After";
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`${label}, ${file.path}`}
      style={styles.side}
      onPress={() =>
        navigator.push({
          title: label,
          render: () => <ImageView asset={asset} name={file.path} />,
        })
      }
    >
      <Image
        source={{ uri: asset.uri }}
        contentFit="contain"
        style={styles.picture}
      />
      <AppText kind="caption" tone="muted" numberOfLines={1}>
        {[
          label,
          asset.width && asset.height
            ? `${asset.width} × ${asset.height}`
            : null,
          formatBytes(asset.sizeBytes),
        ]
          .filter(Boolean)
          .join(" · ")}
      </AppText>
    </Pressable>
  );
}

function Blank({
  symbol,
  text,
}: {
  symbol: "doc" | "doc.badge.plus" | "photo" | "trash";
  text: string;
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.side}>
      <Symbol name={symbol} size={26} weight="light" color={colors.muted} />
      <AppText kind="caption" tone="muted" style={styles.middle}>
        {text}
      </AppText>
    </View>
  );
}

function documentStatus(file: GitChangedFile) {
  const { oldStage, newStage } = gitImageDiffSides(file);
  if (oldStage === null) return { label: "Added", from: null };
  if (newStage === null) return { label: "Deleted", from: null };
  const from = file.previousPath === file.path ? null : file.previousPath;
  if (file.status === "copied") return { label: "Copied", from };
  return from === null
    ? { label: "Modified", from }
    : { label: "Renamed", from };
}

/** A document's change has no lines to show, so it says what happened to it. */
export function DocumentChange({
  remote,
  runningDir,
  file,
}: {
  remote: Live | null;
  runningDir: string;
  file: GitChangedFile;
}) {
  const navigator = useNavigator();
  const { colors } = useAppearance();
  const { label, from } = documentStatus(file);
  const deleted = label === "Deleted";
  return (
    <View style={styles.block}>
      <Symbol
        name="doc.richtext"
        size={30}
        weight="light"
        color={colors.muted}
      />
      <AppText kind="subhead" style={styles.middle}>
        {file.path}
      </AppText>
      {from !== null && (
        <AppText kind="footnote" tone="muted" style={styles.middle}>
          {`from ${from}`}
        </AppText>
      )}
      <AppText kind="footnote" tone="muted">
        {deleted ? label : `${label} · ${formatBytes(file.sizeBytes)}`}
      </AppText>
      {!deleted && (
        <PrimaryButton
          kind="secondary"
          label="Open"
          onPress={() =>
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
            })
          }
        />
      )}
    </View>
  );
}

export function BinaryChange({ file }: { file: GitChangedFile }) {
  const { colors } = useAppearance();
  const kind = documentAssetKindOf(file.path);
  return (
    <View style={styles.block}>
      <Symbol name="doc" size={30} weight="light" color={colors.muted} />
      <AppText kind="subhead">
        {kind === null ? "Binary file" : DOCUMENT_ASSET_LABELS[kind]}
      </AppText>
      <AppText kind="footnote" tone="muted">
        {formatBytes(file.sizeBytes)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  conflicted: { paddingHorizontal: 16, paddingTop: 10 },
  sides: { flexDirection: "row", padding: 8 },
  rule: { width: StyleSheet.hairlineWidth },
  side: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 8,
  },
  picture: { flex: 1, width: "100%" },
  middle: { textAlign: "center" },
  block: { alignItems: "center", gap: 8, padding: 24 },
});
