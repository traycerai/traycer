import {
  adjacentFullscreenBoard,
  boardFrame,
  boardName,
  fullscreenBoardSequence,
} from "@/components/canvas-artifact/canvas-model";
import type { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import { useMemo, useState } from "react";
import type { Remote } from "../../../live/directory/rpc";
import { Loading } from "../../appearance";
import { EmptyState } from "../../parts";
import { useBar } from "../../shell/bar";
import type { TaskRef } from "../../shell/navigator";
import type { Records } from "../records";
import { useCanvasLayout } from "./canvas-layout";
import { artifactsSlice, useTaskArtifacts } from "./live";
import { useFolderLink, useOutsideFiles, type ArtifactOf } from "./useArtifact";
import { ArtifactViewer, type ViewerEvent } from "./viewer/ArtifactViewer";
import type { BoardDestination } from "./viewer/protocol";

interface Props {
  remote: Remote;
  task: TaskRef;
  artifactId: string;
  /** Kept open by the canvas under this screen. */
  store: RecordsCanvasLayoutStore;
  first: BoardDestination;
}

/** One board on the whole screen, in play. */
export function BoardScreen(props: Props) {
  const { records } = useTaskArtifacts(props.remote, props.task);
  const artifact = records?.artifacts.find(({ id }) => id === props.artifactId);
  if (records === null || artifact?.kind !== "canvas")
    return <Loading label="Opening board…" />;
  return <Board {...props} records={records} artifact={artifact} />;
}

function Board({
  remote,
  task,
  store,
  first,
  records,
  artifact,
}: Props & {
  records: Records;
  artifact: ArtifactOf<"canvas">;
}) {
  const { layout } = useCanvasLayout(store, remote.hostId);
  const [destination, setDestination] = useState(first);
  const [fill, setFill] = useState(true);
  const [run, setRun] = useState(0);
  const [failed, setFailed] = useState(false);
  const outside = useOutsideFiles(records);
  const followFolder = useFolderLink(remote, task);
  const { path } = destination;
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
  const board =
    layout !== null && Object.hasOwn(layout.boards, path)
      ? layout.boards[path]
      : null;
  const title = board?.title || boardName(path);
  const paths = layout === null ? [] : fullscreenBoardSequence(layout);
  const open = (next: BoardDestination): void => {
    setFailed(false);
    setDestination(next);
  };
  const step = (by: -1 | 1): string | null =>
    layout && adjacentFullscreenBoard(layout, path, by);
  const move = (by: -1 | 1): void => {
    const next = step(by);
    if (next !== null) open({ path: next, search: "", hash: "" });
  };
  useBar({
    title,
    right: [
      {
        label: "Previous board",
        symbol: "chevron.backward",
        disabled: step(-1) === null,
        onPress: () => move(-1),
      },
      {
        label: "Next board",
        symbol: "chevron.forward",
        disabled: step(1) === null,
        onPress: () => move(1),
      },
      {
        label: "More",
        symbol: "ellipsis",
        menu: [
          {
            title: "Fill width",
            symbol: "arrow.left.and.right",
            selected: fill,
            onPress: () => setFill(true),
          },
          {
            title: "Fit",
            symbol: "arrow.down.right.and.arrow.up.left",
            selected: !fill,
            onPress: () => setFill(false),
          },
          {
            title: "Choose board",
            symbol: "rectangle.on.rectangle",
            children: paths.map((item) => ({
              title: layout?.boards[item]?.title || boardName(item),
              selected: item === path,
              onPress: () => open({ path: item, search: "", hash: "" }),
            })),
          },
        ],
      },
    ],
  });
  if (layout === null || source === null)
    return <Loading label="Opening board…" />;
  if (board === null)
    return (
      <EmptyState
        symbol="rectangle.slash"
        title="This board is no longer on the canvas."
      />
    );
  if (failed)
    return (
      <EmptyState
        symbol="wifi.slash"
        title="Couldn’t load this page from its host."
        action={{
          label: "Retry",
          onPress: () => {
            setFailed(false);
            setRun((count) => count + 1);
          },
        }}
      />
    );
  function hear(event: ViewerEvent): void {
    if (event.type === "board-link") open(event.destination);
    else if (event.type === "artifact-link") followFolder(event.folder);
    else if (event.type === "status" && event.status === "crashed")
      setFailed(true);
  }
  const { w, h } = boardFrame(board);
  return (
    <ArtifactViewer
      key={JSON.stringify([destination, fill, w, h, run])}
      ref={null}
      remote={remote}
      epicId={task.id}
      source={source}
      scrolls
      turn="screen"
      outside={outside}
      view={() => ({
        kind: "board",
        destination,
        title,
        frame: { w, h },
        fill,
        paths,
      })}
      onEvent={hear}
    />
  );
}
