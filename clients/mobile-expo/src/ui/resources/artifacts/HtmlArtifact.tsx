import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import { resolveHtmlCommentArtboard } from "@/lib/comments/frame-comment-anchor";
import { artifactPagePaths } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersion,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import { useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { EmptyState, haptic, toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import type { MenuItem } from "../../shell/bar";
import { Notice } from "../comments/Notice";
import { composeComment, openThread } from "../comments/open";
import { usePins } from "../comments/pins";
import { numberedThreads, useThreads } from "../comments/threads";
import { canCommentOnElements } from "../comments/writes";
import { useArtifactBar } from "./bar";
import { useHeldFolder } from "./body";
import { artifactsSlice } from "./live";
import { canListPageVersions, openPageVersions, sharePage } from "./page-files";
import { useLifetime } from "./stored";
import {
  useFolderLink,
  useOutsideFiles,
  type ArtifactViewProps,
} from "./useArtifact";
import { VersionBanner } from "./versions";
import {
  ArtifactViewer,
  type ViewerEvent,
  type ViewerHandle,
} from "./viewer/ArtifactViewer";
import type { ViewerPin } from "./viewer/protocol";

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const STEP = 1.2;
const clampScale = (scale: number): number =>
  Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

interface Place {
  readonly path: string;
  readonly back: readonly string[];
}

export function HtmlArtifact({
  threadId,
  asksWhere,
  ...props
}: ArtifactViewProps<"html"> & {
  threadId: string | null;
  /** Opens ready for a tap on what to comment on. */
  asksWhere: boolean;
}) {
  const { remote, task, artifact, records } = props;
  const go = useNavigator();
  const { colors } = useAppearance();
  const viewer = useRef<ViewerHandle>(null);
  const lifetime = useLifetime();
  const [version, setVersion] = useState<HtmlArtifactVersion | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [scale, setScale] = useState(1);
  const [lost, setLost] = useState<"missing" | "unreachable" | null>(null);
  const [run, setRun] = useState(0);
  const [commenting, setCommenting] = useState(asksWhere);
  useHeldFolder(remote, task.id, artifact.id, records.epoch);
  const outside = useOutsideFiles(records);
  const followFolder = useFolderLink(remote, task);
  const threads = useThreads(task.id, artifact.id, records);

  const slice = artifactsSlice(records);
  const paths = artifactSourcePathsFor(slice.byId[artifact.id], slice);
  // The newest version is the page as it is, so it is not an older one.
  const older =
    version !== null &&
    paths !== null &&
    htmlArtifactVersionIdentity(version) !==
      htmlArtifactVersionIdentity({
        manifest: artifact.head,
        entryPath: paths.entryPath,
      })
      ? version
      : null;
  const entryPath = older?.entryPath ?? paths?.entryPath ?? "index.html";
  const manifest = older?.manifest ?? artifact.head;
  const treePath = paths?.treePath ?? null;
  const source = useMemo(
    () =>
      manifest === null || treePath === null
        ? null
        : { artifactId: artifact.id, treePath, manifest },
    [artifact.id, manifest, treePath],
  );
  const path = place?.path ?? entryPath;
  const back = place?.back ?? [];

  const placed = useMemo(
    (): readonly ViewerPin[] =>
      older !== null
        ? []
        : numberedThreads(threads).flatMap(({ thread, number }) => {
            const { artboard, elementId } = thread.data;
            return elementId === undefined || artboard === undefined
              ? []
              : [
                  {
                    threadId: thread.threadId,
                    label: String(number),
                    page: resolveHtmlCommentArtboard(artifact, artboard),
                    elementId,
                    resolved: thread.resolved,
                  },
                ];
          }),
    [artifact, older, threads],
  );

  function show(next: Place): void {
    setPlace(next);
    setLost(null);
    onLeave();
    viewer.current?.send({ type: "page", path: next.path });
  }
  const { pins, onReady, onLeave } = usePins({
    artifactId: artifact.id,
    threadId,
    placed,
    viewer,
    reach: ({ page }) => {
      if (page === path) return true;
      show({ path: page, back: [...back, path] });
      return false;
    },
  });
  function comment(on: boolean): void {
    if (
      on &&
      manifest !== null &&
      !artifactPagePaths(manifest).includes(path)
    ) {
      toast({ message: "Comments can’t be added on this page." });
      return;
    }
    haptic("selection");
    setCommenting(on);
    viewer.current?.send({ type: "commenting", on });
  }
  function zoom(next: number): void {
    setScale(next);
    viewer.current?.send({ type: "scale", scale: next });
  }

  function hear(event: ViewerEvent): void {
    switch (event.type) {
      case "status":
        if (event.status === "crashed") setLost("unreachable");
        if (event.status !== "ready") {
          onLeave();
          return;
        }
        viewer.current?.send({ type: "commenting", on: commenting });
        onReady();
        return;
      case "page":
        if (event.path !== path)
          setPlace({ path: event.path, back: [...back, path] });
        setLost(null);
        return;
      case "missing":
        // The history can list a page whose file never arrived.
        setLost(
          manifest !== null && !Object.hasOwn(manifest.files, entryPath)
            ? "unreachable"
            : "missing",
        );
        return;
      case "unreachable":
        setLost("unreachable");
        return;
      case "scale":
        setScale(event.scale);
        return;
      case "artifact-link":
        followFolder(event.folder);
        return;
      case "pin":
        openThread(go, task, {
          artifactId: artifact.id,
          threadId: event.threadId,
        });
        return;
      case "pick":
        haptic("tap");
        composeComment(go, remote, task, {
          artifact,
          anchor: event.anchor,
          quote: event.quote,
          onClose: () => viewer.current?.send({ type: "draft-closed" }),
          onSent: () => comment(false),
        });
    }
  }

  const several = manifest !== null && artifactPagePaths(manifest).length > 1;
  const away = path !== entryPath;
  const percent = Math.round(scale * 100);
  const menu: MenuItem[] = [
    ...(older === null && canCommentOnElements(remote)
      ? [
          {
            title: "Add comment",
            symbol: "plus.bubble" as const,
            onPress: () => comment(true),
          },
        ]
      : []),
    ...(several || away || back.length > 0
      ? [
          {
            title: "Home",
            symbol: "house" as const,
            disabled: !away && lost !== "missing",
            onPress: () => show({ path: entryPath, back: [...back, path] }),
          },
        ]
      : []),
    {
      title: `Zoom, ${percent}%`,
      symbol: "textformat.size",
      children: [
        {
          title: "Zoom In",
          symbol: "plus.magnifyingglass",
          disabled: scale >= MAX_SCALE,
          onPress: () => zoom(clampScale(scale * STEP)),
        },
        {
          title: "Zoom Out",
          symbol: "minus.magnifyingglass",
          disabled: scale <= MIN_SCALE,
          onPress: () => zoom(clampScale(scale / STEP)),
        },
        {
          title: "Actual size",
          disabled: percent === 100,
          onPress: () => zoom(1),
        },
      ],
    },
    ...(canListPageVersions(remote)
      ? [
          {
            title: "Version history",
            symbol: "clock.arrow.circlepath" as const,
            onPress: () =>
              openPageVersions(go, {
                remote,
                epicId: task.id,
                artifactId: artifact.id,
                isShown: older === null ? null : ({ id }) => id === older.id,
                onSelect: (next) => {
                  setVersion(next);
                  setPlace(null);
                  setLost(null);
                  comment(false);
                },
              }),
          },
        ]
      : []),
    {
      title: "Download ZIP",
      symbol: "square.and.arrow.up",
      onPress: () => {
        if (manifest !== null)
          void sharePage(remote, task.id, artifact.title, manifest, lifetime());
      },
    },
  ];
  useArtifactBar(props, {
    title: null,
    buttons:
      back.length > 0
        ? [
            {
              label: "Previous page",
              symbol: "arrow.uturn.backward",
              onPress: () =>
                show({ path: back[back.length - 1], back: back.slice(0, -1) }),
            },
          ]
        : [],
    menu,
  });

  if (source === null)
    return (
      <EmptyState
        symbol="doc.richtext"
        title="This page has no files yet."
        detail="It opens here as soon as its computer has captured it."
      />
    );
  return (
    <View style={common.fill}>
      {older !== null && (
        <VersionBanner
          version={{
            number: older.versionNumber,
            capturedAt: older.manifest.capturedAt,
          }}
          detail="Comments are on the latest version"
          onLatest={() => {
            setVersion(null);
            setPlace(null);
            setLost(null);
          }}
        />
      )}
      <ArtifactViewer
        key={`${older?.id ?? "latest"}:${run}`}
        ref={viewer}
        remote={remote}
        epicId={task.id}
        source={source}
        scrolls={false}
        turn="screen"
        outside={older === null ? outside : nowhere}
        view={() => ({ kind: "html", entryPath, path, scale, pins })}
        onEvent={hear}
      />
      {lost !== null && (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: colors.background },
          ]}
        >
          <EmptyState
            symbol={lost === "missing" ? "doc.questionmark" : "wifi.slash"}
            title={
              lost === "missing"
                ? "This page is not in the artifact."
                : "Couldn’t load this page from its host."
            }
            action={
              lost === "missing"
                ? {
                    label: "Go home",
                    onPress: () => show({ path: entryPath, back }),
                  }
                : {
                    label: "Retry",
                    onPress: () => {
                      setLost(null);
                      setRun((count) => count + 1);
                    },
                  }
            }
          />
        </View>
      )}
      {commenting && (
        <Notice
          text="Tap something on the page, or select text, to comment on it."
          onDone={() => comment(false)}
        />
      )}
    </View>
  );
}

const nowhere = (): null => null;
