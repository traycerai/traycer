import {
  artifactFileName,
  artifactSourcePathsFor,
} from "@/lib/artifacts/artifact-object-paths";
import {
  artifactFileViewer,
  type ArtifactFileViewer,
} from "@/lib/files/artifact-file-viewer";
import { MAX_ASSET_BYTES } from "@traycer/protocol/host/asset-stream-schemas";
import type { FileArtifactVersion } from "@traycer/protocol/host/epic/file-artifact-versions";
import { useMemo, useRef, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";
import { call, type Remote } from "../../../live/directory/rpc";
import { common, Loading } from "../../appearance";
import { AppText, EmptyState, toast } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import { DocumentView, ImageView } from "../files/AssetView";
import type { Asset } from "../files/assets";
import { CodeView, displayText, useHighlight } from "../files/CodeView";
import { useFileWrap } from "../files/preferences";
import { useLoad } from "../files/load";
import { shareFile } from "../files/share";
import { canCommentOnElements } from "../comments/writes";
import { useArtifactBar } from "./bar";
import { useHeldFolder } from "./body";
import type { FilePages } from "./file-pages";
import { artifactsSlice } from "./live";
import { readBytes, type ObjectRef } from "./objects";
import { openOutline } from "./outline";
import { PdfArtifact } from "./PdfArtifact";
import { SlidesArtifact } from "./SlidesArtifact";
import { storeObject, useLifetime } from "./stored";
import type { ArtifactViewProps } from "./useArtifact";
import { openVersions, VersionBanner } from "./versions";
import { ArtifactViewer, type ViewerHandle } from "./viewer/ArtifactViewer";
import { PdfView, type PdfHeading, type PdfViewRef } from "./viewer/native";

const PREVIEW_BYTES = 100_000;
const nothing = (): null => null;

export function FileArtifact({
  threadId,
  ...props
}: ArtifactViewProps<"file"> & { threadId: string | null }) {
  const { remote, task, artifact, records } = props;
  const go = useNavigator();
  const lifetime = useLifetime();
  const [version, setVersion] = useState<FileArtifactVersion | null>(null);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  /** The file that only the system's own reader can draw. */
  const [plain, setPlain] = useState<string | null>(null);
  const pdf = useRef<PdfViewRef>(null);
  const slides = useRef<ViewerHandle>(null);
  const [contents, setContents] = useState<{
    readonly sha256: string;
    readonly headings: readonly PdfHeading[];
  } | null>(null);
  useHeldFolder(remote, task.id, artifact.id, records.epoch);
  const older =
    version !== null && version.object.sha256 !== artifact.object.sha256
      ? version
      : null;
  const object = older?.object ?? artifact.object;
  const name = artifactFileName(artifact);
  const viewer = artifactFileViewer(name, object.mediaType);
  // Both views came with the build that has the find bar.
  const paged =
    (viewer === "pdf" || viewer === "pptx") &&
    PdfView !== null &&
    object.byteLength <= MAX_ASSET_BYTES &&
    plain !== object.sha256;

  async function save(): Promise<void> {
    const signal = lifetime();
    setSaving(true);
    try {
      const file = await storeObject(remote, task.id, name, object, signal);
      if (!signal.aborted) await shareFile(file);
    } catch {
      if (signal.aborted) return;
      toast({
        message: "Couldn’t save this file. Please retry.",
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  }
  const menu: MenuItem[] = [
    ...(paged && older === null && canCommentOnElements(remote)
      ? [
          {
            title: "Add comment",
            symbol: "plus.bubble" as const,
            onPress: () => setAsking(true),
          },
        ]
      : []),
    ...(paged
      ? [
          {
            title: "Find",
            symbol: "magnifyingglass" as const,
            onPress: () =>
              void (viewer === "pdf" ? pdf : slides).current?.find(),
          },
        ]
      : []),
    ...(contents?.sha256 === object.sha256 && contents.headings.length > 0
      ? [
          {
            title: "Contents",
            symbol: "list.bullet.indent" as const,
            onPress: () =>
              openOutline(go, {
                headings: contents.headings,
                onSelect: (index) => void pdf.current?.follow(index),
              }),
          },
        ]
      : []),
    ...(paged && viewer === "pdf"
      ? [
          {
            title: "Rotate",
            symbol: "rotate.right" as const,
            onPress: () => void pdf.current?.rotate(),
          },
        ]
      : []),
    ...(remote.unaryVersion("epic.listFileArtifactVersions") === null
      ? []
      : [
          {
            title: "Version history",
            symbol: "clock.arrow.circlepath" as const,
            onPress: () =>
              openVersions<FileArtifactVersion>(go, {
                load: (before) =>
                  call(
                    remote,
                    "epic.listFileArtifactVersions",
                    {
                      epicId: task.id,
                      artifactId: artifact.id,
                      limit: 20,
                      ...(before === null ? {} : { before }),
                    },
                    null,
                  ),
                describe: ({ versionNumber, capturedAt }) => ({
                  number: versionNumber,
                  capturedAt,
                }),
                isShown: older === null ? null : ({ id }) => id === older.id,
                onSelect: (next) => {
                  setVersion(next);
                  setAsking(false);
                },
              }),
          },
        ]),
  ];
  useArtifactBar(props, {
    title: name,
    buttons: [
      {
        label: "Save file",
        symbol: "square.and.arrow.up",
        disabled: saving,
        onPress: () => void save(),
      },
    ],
    menu,
  });
  const slice = artifactsSlice(records);
  const treePath =
    artifactSourcePathsFor(slice.byId[artifact.id], slice)?.treePath ?? "";
  return (
    <View style={common.fill}>
      {older !== null && (
        <VersionBanner
          version={{
            number: older.versionNumber,
            capturedAt: older.capturedAt,
          }}
          detail={null}
          onLatest={() => setVersion(null)}
        />
      )}
      <Contents
        key={object.sha256}
        remote={remote}
        task={task}
        artifactId={artifact.id}
        treePath={treePath}
        name={name}
        object={object}
        viewer={viewer}
        pdf={pdf}
        slides={slides}
        onHeadings={(headings) =>
          setContents({ sha256: object.sha256, headings })
        }
        pages={
          paged
            ? {
                remote,
                task,
                artifact,
                records,
                sha256: object.sha256,
                latest: older === null,
                threadId,
                asking,
                onAsked: () => setAsking(false),
                onFail: () => {
                  setPlain(object.sha256);
                  setAsking(false);
                },
              }
            : null
        }
        arriving={
          object.byteLength === 0 &&
          "status" in object &&
          object.status === "queued" &&
          object.mediaType === "application/octet-stream"
        }
        onSave={() => void save()}
      />
    </View>
  );
}

interface ContentsProps {
  remote: Remote;
  task: TaskRef;
  artifactId: string;
  treePath: string;
  name: string;
  object: ObjectRef;
  viewer: ArtifactFileViewer | null;
  /** `null` when only the system's own reader can show the file. */
  pages: FilePages | null;
  pdf: RefObject<PdfViewRef | null>;
  slides: RefObject<ViewerHandle | null>;
  onHeadings: (headings: readonly PdfHeading[]) => void;
  /** The computer that made the file has not sent it yet. */
  arriving: boolean;
  onSave: () => void;
}

function Contents(props: ContentsProps) {
  const { viewer, object, arriving, onSave } = props;
  const save = { label: "Save file", onPress: onSave };
  if (arriving) return <Loading label="Loading file…" />;
  if (viewer === null)
    return (
      <EmptyState
        symbol="doc"
        title="No preview is available. Save the file to open it."
        action={save}
      />
    );
  if (viewer === "audio" || viewer === "video") return <Media {...props} />;
  if (viewer !== "text" && object.byteLength > MAX_ASSET_BYTES)
    return (
      <EmptyState
        symbol="doc"
        title="This file is too large to preview. Save it to open it."
        action={save}
      />
    );
  switch (viewer) {
    case "text":
      return <TextFile {...props} />;
    case "pptx":
      return props.pages !== null ? (
        <SlidesArtifact
          {...props.pages}
          treePath={props.treePath}
          name={props.name}
          object={object}
          viewer={props.slides}
        />
      ) : (
        <StoredFile {...props} viewer="docx" />
      );
    default:
      return <StoredFile {...props} viewer={viewer} />;
  }
}

function Unreadable({ onRetry }: { onRetry: () => void }) {
  return (
    <EmptyState
      symbol="wifi.slash"
      title="Couldn’t load this file."
      action={{ label: "Retry", onPress: onRetry }}
    />
  );
}

/** A picture or a document, which the system reads from a file. */
function StoredFile({
  remote,
  task,
  name,
  object,
  viewer,
  pages,
  pdf,
  onHeadings,
}: ContentsProps & { viewer: "image" | "pdf" | "docx" }) {
  const { result, reload } = useLoad<Asset | null>({
    remote,
    subject: object.sha256,
    revision: 0,
    recent: null,
    load: async (source) =>
      source && {
        uri: await storeObject(source, task.id, name, object, source.signal),
        mediaType: object.mediaType,
        sizeBytes: object.byteLength,
        width: null,
        height: null,
      },
  });
  if (result.status === "error") return <Unreadable onRetry={reload} />;
  if (result.status === "loading" || result.data === null)
    return <Loading label="Loading file…" />;
  switch (viewer) {
    case "image":
      return <ImageView asset={result.data} name={name} />;
    case "pdf":
      return PdfView !== null && pages !== null ? (
        <PdfArtifact
          {...pages}
          View={PdfView}
          uri={result.data.uri}
          pages={pdf}
          onHeadings={onHeadings}
        />
      ) : (
        <DocumentView asset={result.data} kind="pdf" />
      );
    case "docx":
      return <DocumentView asset={result.data} kind="docx" />;
  }
}

const NO_MATCHES = new Map<number, never>();

function TextFile({ remote, task, name, object }: ContentsProps) {
  const [wrap] = useFileWrap();
  const { result, reload } = useLoad<string>({
    remote,
    subject: object.sha256,
    revision: 0,
    recent: null,
    load: async (source) =>
      source === null
        ? ""
        : new TextDecoder().decode(
            await readBytes(
              source,
              task.id,
              object,
              PREVIEW_BYTES,
              source.signal,
            ),
          ),
  });
  const text = result.status === "ready" ? result.data : null;
  const lines = useMemo(
    () => (text === null ? [] : displayText(text).split("\n")),
    [text],
  );
  const highlighted = useHighlight(text, name);
  if (result.status === "error") return <Unreadable onRetry={reload} />;
  if (text === null) return <Loading label="Loading file…" />;
  return (
    <CodeView
      lines={lines}
      highlighted={highlighted}
      wrap={wrap}
      matches={NO_MATCHES}
      current={null}
      focus={null}
      header={
        object.byteLength > PREVIEW_BYTES ? (
          <AppText kind="footnote" tone="notice" style={styles.note}>
            Preview truncated. Save for the full file.
          </AppText>
        ) : null
      }
      onRefresh={reload}
    />
  );
}

/** A recording or a video, read in spans while it plays. */
function Media({
  remote,
  task,
  artifactId,
  treePath,
  name,
  object,
  onSave,
}: ContentsProps) {
  const [failed, setFailed] = useState(false);
  const source = useMemo(
    () => ({ artifactId, treePath, manifest: { files: { [name]: object } } }),
    [artifactId, treePath, name, object],
  );
  if (failed)
    return (
      <EmptyState
        symbol="play.slash"
        title="This file can’t be previewed here. Save it to open it."
        action={{ label: "Save file", onPress: onSave }}
      />
    );
  return (
    <ArtifactViewer
      ref={null}
      remote={remote}
      epicId={task.id}
      source={source}
      scrolls
      turn="screen"
      outside={nothing}
      view={() => ({
        kind: "media",
        path: name,
        mediaType: object.mediaType,
        title: name,
      })}
      onEvent={(event) => {
        if (event.type === "media-failed" || event.type === "unreachable")
          setFailed(true);
      }}
    />
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 16, paddingVertical: 8 },
});
