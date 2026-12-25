import { boardName } from "@/components/canvas-artifact/canvas-model";
import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import { useEffect, useMemo, useRef, useState } from "react";
import { Loading } from "../../appearance";
import { EmptyState } from "../../parts";
import type { MenuItem } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { openThread } from "../comments/open";
import { useReveal } from "../comments/reveal";
import { useThreads } from "../comments/threads";
import { useArtifactBar } from "./bar";
import { BoardScreen } from "./BoardScreen";
import { pageItems, useCanvasLayout, useCanvasStore } from "./canvas-layout";
import { artifactsSlice } from "./live";
import {
  useFolderLink,
  useOutsideFiles,
  type ArtifactViewProps,
} from "./useArtifact";
import {
  ArtifactViewer,
  type ViewerEvent,
  type ViewerHandle,
} from "./viewer/ArtifactViewer";
import type { BoardDestination, CanvasView } from "./viewer/protocol";

/** A canvas to look around in: move, zoom, play a board, open one. */
export function CanvasArtifact({
  threadId,
  ...props
}: ArtifactViewProps<"canvas"> & { threadId: string | null }) {
  const { remote, task, artifact, records } = props;
  const go = useNavigator();
  const viewer = useRef<ViewerHandle>(null);
  const views = useRef(new Map<string, CanvasView>());
  const store = useCanvasStore(remote, task.id, artifact.id);
  const { layout, failure } = useCanvasLayout(store, remote.hostId);
  const [chosen, setChosen] = useState<string | null>(null);
  const [arriving, setArriving] = useState<BoardDestination | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const outside = useOutsideFiles(records);
  const followFolder = useFolderLink(remote, task);
  const threads = useThreads(task.id, artifact.id, records);

  const manifest = artifact.head;
  const slice = artifactsSlice(records);
  const treePath =
    artifactSourcePathsFor(slice.byId[artifact.id], slice)?.treePath ?? null;
  const source = useMemo(
    () =>
      treePath === null
        ? null
        : { artifactId: artifact.id, treePath, manifest },
    [artifact.id, manifest, treePath],
  );
  const files = useMemo(() => new Set(Object.keys(manifest.files)), [manifest]);
  const pages = layout?.pages ?? [];
  const page =
    pages.find(({ id }) => id === chosen)?.id ?? pages.at(0)?.id ?? "";
  const items = useMemo(
    () => (layout === null ? null : pageItems(layout, page, files)),
    [layout, page, files],
  );
  useEffect(() => {
    if (items !== null) viewer.current?.send({ type: "items", items });
  }, [items]);

  function pageOf(path: string): string {
    const board =
      layout !== null && Object.hasOwn(layout.boards, path)
        ? layout.boards[path]
        : undefined;
    return board?.page ?? pages.at(0)?.id ?? "";
  }
  function showBoard(path: string): void {
    const next = pageOf(path);
    if (next === page) viewer.current?.send({ type: "center", path });
    else {
      setArriving({ path, search: "", hash: "" });
      setChosen(next);
    }
  }
  function reveal(id: string): void {
    const board = threads.find((thread) => thread.threadId === id)?.data;
    if (board?.artboard !== undefined) showBoard(board.artboard);
    else if (board?.page !== undefined) setChosen(board.page);
  }
  useReveal(artifact.id, reveal);
  const landed = useRef(threadId === null);
  useEffect(() => {
    if (landed.current || threadId === null || layout === null) return;
    landed.current = true;
    reveal(threadId);
    openThread(go, task, { artifactId: artifact.id, threadId });
  });

  function openBoard(destination: BoardDestination): void {
    if (store === null || source === null) return;
    go.pushRoot({
      title: boardName(destination.path),
      render: () => (
        <BoardScreen
          remote={remote}
          task={task}
          artifactId={artifact.id}
          store={store}
          first={destination}
        />
      ),
    });
  }

  function hear(event: ViewerEvent): void {
    switch (event.type) {
      case "view":
        views.current.set(page, event.view);
        return;
      case "playing":
        setPlaying(event.path);
        return;
      case "open-board":
        openBoard({ path: event.path, search: "", hash: "" });
        return;
      case "board-link":
        setArriving(event.destination);
        setChosen(pageOf(event.destination.path));
        return;
      case "artifact-link":
        followFolder(event.folder);
        return;
      case "pin":
        openThread(go, task, {
          artifactId: artifact.id,
          threadId: event.threadId,
        });
    }
  }

  const boards = items?.boards ?? [];
  const menu: MenuItem[] = [
    ...(pages.length > 1
      ? [
          {
            title: "Pages",
            symbol: "square.on.square" as const,
            children: pages.map(({ id, name }) => ({
              title: name || "Untitled page",
              selected: id === page,
              onPress: () => {
                setArriving(null);
                setChosen(id);
              },
            })),
          },
        ]
      : []),
    ...(boards.length > 0
      ? [
          {
            title: "Boards",
            symbol: "rectangle.on.rectangle" as const,
            children: boards.map(([path, board]) => ({
              title: board.title || boardName(path),
              onPress: () => viewer.current?.send({ type: "center", path }),
            })),
          },
        ]
      : []),
  ];
  useArtifactBar(props, {
    title: null,
    buttons:
      playing === null
        ? []
        : [
            {
              label: "Stop",
              symbol: "stop.fill",
              onPress: () => viewer.current?.send({ type: "stop" }),
            },
          ],
    menu,
  });

  if (failure !== null)
    return (
      <EmptyState
        symbol="rectangle.on.rectangle.slash"
        title={failure.message}
        action={
          failure.retry
            ? { label: "Retry", onPress: () => store?.reopenIfClosed() }
            : undefined
        }
      />
    );
  if (items === null || source === null)
    return <Loading label="Opening canvas…" />;
  if (items.boards.length === 0 && items.notes.length === 0)
    return (
      <EmptyState
        symbol="rectangle.on.rectangle"
        title={
          pages.length > 1 ? "This page is empty." : "This canvas is empty."
        }
      />
    );
  return (
    <ArtifactViewer
      key={page}
      ref={viewer}
      remote={remote}
      epicId={task.id}
      source={source}
      scrolls
      turn="screen"
      outside={outside}
      view={() => ({
        kind: "canvas",
        items,
        view: views.current.get(page) ?? null,
        play: arriving,
      })}
      onEvent={hear}
    />
  );
}
