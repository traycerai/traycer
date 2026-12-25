import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersion,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { Image } from "expo-image";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import type { Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText, IconButton, PrimaryButton } from "../../parts";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import { canCommentOnElements } from "../comments/writes";
import type { Records } from "../records";
import { artifactsSlice, useTaskArtifacts } from "./live";
import { openToComment } from "./open";
import { canListPageVersions, openPageVersions, sharePage } from "./page-files";
import { useLifetime } from "./stored";
import { dropStill, heldStill, keepStill, type Still } from "./stills";
import { useFolderLink, useOutsideFiles } from "./useArtifact";
import {
  ArtifactViewer,
  type ViewerEvent,
  type ViewerHandle,
} from "./viewer/ArtifactViewer";
import { ArtifactWebView } from "./viewer/native";
import type { ViewerSource } from "./viewer/protocol";

const MIN_HEIGHT = 80;
const MAX_HEIGHT = 4000;
/** How long a page must keep its height before its picture is taken. */
const SETTLE_MS = 450;
type Shown =
  | { readonly kind: "notice"; readonly text: string }
  | {
      readonly kind: "page";
      readonly page: HtmlArtifactVersionSelection;
      readonly treePath: string;
      /** The page as the artifact has it now. */
      readonly latest: boolean;
      /** The turn's own page is gone, and the latest stands in for it. */
      readonly standsIn: boolean;
    };

/** What a card shows, for the page and for the controls over it. */
export interface InlineArtifactState {
  readonly remote: Remote;
  readonly task: TaskRef;
  readonly stamp: ToolCallArtifactStamp;
  readonly records: Records | null;
  readonly shown: Shown;
  readonly pick: (version: HtmlArtifactVersion | null) => void;
  /** The files of the page on show are gone. */
  readonly onLost: () => void;
}

/** The page a turn left, until another version is chosen. */
type Picked =
  | { readonly kind: "capture"; readonly lost: boolean }
  | {
      readonly kind: "version";
      /** `null` is the latest. */
      readonly version: HtmlArtifactVersion | null;
      readonly lost: boolean;
    };

const said = (text: string): Shown => ({ kind: "notice", text });

function shownPage(
  records: Records | null,
  stamp: ToolCallArtifactStamp,
  picked: Picked,
): Shown {
  if (records === null) return said("Loading artifact");
  const artifact = records.artifacts.find(({ id }) => id === stamp.artifactId);
  if (artifact === undefined)
    return said(
      records.synced ? "This artifact was deleted." : "Loading artifact",
    );
  const slice = artifactsSlice(records);
  const paths = artifactSourcePathsFor(slice.byId[artifact.id], slice);
  if (paths === null || ArtifactWebView === null)
    return said("Artifact unavailable.");
  const { treePath, entryPath } = paths;
  const head = artifact.kind === "html" ? artifact.head : null;
  const live = head === null ? null : { manifest: head, entryPath };
  if (picked.kind === "version") {
    const page = picked.version ?? live;
    if (page === null || picked.lost)
      return said("This version can’t be shown here.");
    return {
      kind: "page",
      page,
      treePath,
      latest: isSamePage(page, live),
      standsIn: false,
    };
  }
  if (picked.lost && live !== null)
    return { kind: "page", page: live, treePath, latest: true, standsIn: true };
  const page = { manifest: stamp.manifest, entryPath };
  return {
    kind: "page",
    page,
    treePath,
    latest: isSamePage(page, live),
    standsIn: false,
  };
}

function isSamePage(
  page: HtmlArtifactVersionSelection,
  other: HtmlArtifactVersionSelection | null,
): boolean {
  return (
    other !== null &&
    htmlArtifactVersionIdentity(page) === htmlArtifactVersionIdentity(other)
  );
}

export function useInlineArtifact({
  remote,
  task,
  stamp,
}: {
  remote: Remote;
  task: TaskRef;
  stamp: ToolCallArtifactStamp;
}): InlineArtifactState {
  const { records } = useTaskArtifacts(remote, task);
  const [picked, setPicked] = useState<Picked>({
    kind: "capture",
    lost: false,
  });
  const shown = useMemo(
    () => shownPage(records, stamp, picked),
    [picked, records, stamp],
  );
  return {
    remote,
    task,
    stamp,
    records,
    shown,
    pick: (version) => setPicked({ kind: "version", version, lost: false }),
    onLost: () => setPicked((held) => ({ ...held, lost: true })),
  };
}

/** Which version of the page is on show, and the page as a file. */
export function InlineArtifactControls({
  inline: { remote, task, stamp, shown, pick },
}: {
  inline: InlineArtifactState;
}) {
  const go = useNavigator();
  const lifetime = useLifetime();
  const page = shown.kind === "page" ? shown : null;
  return (
    <>
      {canListPageVersions(remote) && (
        <IconButton
          symbol="clock.arrow.circlepath"
          label="Version history"
          onPress={() =>
            openPageVersions(go, {
              remote,
              epicId: task.id,
              artifactId: stamp.artifactId,
              isShown:
                page?.latest === true
                  ? null
                  : (version) =>
                      page !== null && isSamePage(version, page.page),
              onSelect: pick,
            })
          }
        />
      )}
      {page?.latest === true && canCommentOnElements(remote) && (
        <IconButton
          symbol="plus.bubble"
          label="Add comment"
          onPress={() => openToComment(go, task, stamp.artifactId)}
        />
      )}
      {page !== null && (
        <IconButton
          symbol="square.and.arrow.up"
          label="Download ZIP"
          onPress={() =>
            void sharePage(
              remote,
              task.id,
              stamp.title,
              page.page.manifest,
              lifetime(),
            )
          }
        />
      )}
    </>
  );
}

/**
 * The page an agent made, as the turn that made it left it, at the height the
 * page asks for. It stands as a picture until it is tapped, so a long chat
 * runs at most one page.
 */
export function InlineArtifactPage({
  inline: { remote, task, stamp, records, shown, onLost },
}: {
  inline: InlineArtifactState;
}) {
  if (shown.kind === "notice") return <Said text={shown.text} />;
  if (records === null) return null;
  const { page, treePath, latest, standsIn } = shown;
  return (
    <View>
      {standsIn && (
        <AppText kind="caption" tone="muted" style={styles.caption}>
          Showing latest
        </AppText>
      )}
      <Page
        key={htmlArtifactVersionIdentity(page)}
        remote={remote}
        task={task}
        records={records}
        artifactId={stamp.artifactId}
        title={stamp.title}
        manifest={page.manifest}
        latest={latest}
        treePath={treePath}
        entryPath={page.entryPath}
        onLost={onLost}
      />
    </View>
  );
}

function Page({
  remote,
  task,
  records,
  artifactId,
  title,
  manifest,
  latest,
  treePath,
  entryPath,
  onLost,
}: {
  remote: Remote;
  task: TaskRef;
  records: Records;
  artifactId: string;
  title: string;
  manifest: ArtifactManifest;
  /** An older page does not reach the task's artifacts as they are now. */
  latest: boolean;
  treePath: string;
  entryPath: string;
  onLost: () => void;
}) {
  const { colors, dark } = useAppearance();
  const { width } = useWindowDimensions();
  const viewer = useRef<ViewerHandle>(null);
  const outside = useOutsideFiles(records);
  const followFolder = useFolderLink(remote, task);
  const source = useMemo(
    (): ViewerSource => ({ artifactId, treePath, manifest }),
    [artifactId, manifest, treePath],
  );
  const key = useMemo(
    () =>
      [
        dark,
        width,
        entryPath,
        ...Object.entries(manifest.files)
          .map(([path, { sha256 }]) => `${path} ${sha256}`)
          .sort(),
      ].join("\n"),
    [dark, entryPath, manifest, width],
  );
  const [taken, setTaken] = useState<{
    readonly key: string;
    readonly still: Still | null;
  }>(() => ({ key, still: heldStill(key) }));
  if (taken.key !== key) setTaken({ key, still: heldStill(key) });
  const still = taken.key === key ? taken.still : null;
  const [height, setHeight] = useState<number | null>(still?.height ?? null);
  const [tapped, setTapped] = useState(false);
  const [ready, setReady] = useState(false);
  const [ended, setEnded] = useState<"crashed" | "unreachable" | null>(null);
  const [run, setRun] = useState(0);

  const pictures = ready && still === null;
  useEffect(() => {
    if (!pictures || height === null) return;
    let open = true;
    const timer = setTimeout(() => {
      void viewer.current?.snapshot().then(
        (uri) => {
          if (uri === null) return;
          if (remote.signal.aborted) {
            dropStill({ uri, height });
            return;
          }
          const still = keepStill(key, { uri, height });
          if (open) setTaken({ key, still });
        },
        () => undefined,
      );
    }, SETTLE_MS);
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [height, key, pictures, remote]);

  function hear(event: ViewerEvent): void {
    switch (event.type) {
      case "status":
        setReady(event.status === "ready");
        if (event.status === "crashed") setEnded("crashed");
        return;
      case "height":
        setHeight(
          Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(event.height))),
        );
        return;
      case "file-missing":
        if (
          Object.values(manifest.files).some((f) => f.sha256 === event.sha256)
        )
          onLost();
        return;
      case "missing":
      case "unreachable":
        setEnded("unreachable");
        return;
      case "artifact-link":
        followFolder(event.folder);
    }
  }

  if (ended !== null)
    return (
      <View>
        <Said
          text={
            ended === "crashed"
              ? "This artifact stopped responding."
              : "Artifact unavailable."
          }
        />
        <PrimaryButton
          kind="secondary"
          label="Reload"
          style={styles.reload}
          onPress={() => {
            setEnded(null);
            setReady(false);
            setRun((count) => count + 1);
          }}
        />
      </View>
    );
  const live = tapped || still === null;
  return (
    <View
      style={[
        styles.page,
        { height: height ?? MIN_HEIGHT, backgroundColor: colors.background },
      ]}
    >
      {live && (
        <ArtifactViewer
          key={run}
          ref={viewer}
          remote={remote}
          epicId={task.id}
          source={source}
          scrolls={false}
          turn={tapped ? "tapped" : "picture"}
          outside={latest ? outside : nowhere}
          view={() => ({
            kind: "html",
            entryPath,
            path: entryPath,
            scale: 1,
            pins: [],
          })}
          onEvent={hear}
        />
      )}
      {still !== null && !(tapped && ready) && (
        <Pressable
          accessibilityRole="imagebutton"
          accessibilityLabel={title}
          accessibilityHint="Lets you use the page here"
          onPress={() => {
            setReady(false);
            setTapped(true);
          }}
          style={StyleSheet.absoluteFill}
        >
          <Image
            source={{ uri: still.uri }}
            contentFit="fill"
            style={StyleSheet.absoluteFill}
          />
        </Pressable>
      )}
    </View>
  );
}

const nowhere = (): null => null;

function Said({ text }: { text: string }) {
  return (
    <AppText kind="subhead" tone="muted" style={styles.said}>
      {text}
    </AppText>
  );
}

const styles = StyleSheet.create({
  caption: { paddingBottom: 6 },
  page: { overflow: "hidden" },
  said: { padding: 16 },
  reload: { alignSelf: "flex-start", marginLeft: 16, marginBottom: 16 },
});
