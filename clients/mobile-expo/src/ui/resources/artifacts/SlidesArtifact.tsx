import { useEffect, useMemo, useState, type RefObject } from "react";
import { View } from "react-native";
import { common } from "../../appearance";
import { haptic } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { Notice } from "../comments/Notice";
import { composeComment, openThread } from "../comments/open";
import { usePins } from "../comments/pins";
import { useThreads } from "../comments/threads";
import type { FilePages } from "./file-pages";
import type { ObjectRef } from "./objects";
import { PageNumber } from "./PageNumber";
import {
  ArtifactViewer,
  type ViewerEvent,
  type ViewerHandle,
} from "./viewer/ArtifactViewer";
import type { ViewerPin } from "./viewer/protocol";

const nothing = (): null => null;
const always = (): boolean => true;

/** A presentation, one slide below the other, with its comments. */
export function SlidesArtifact({
  remote,
  task,
  artifact,
  records,
  sha256,
  latest,
  threadId,
  asking,
  onAsked,
  onFail,
  treePath,
  name,
  object,
  viewer,
}: FilePages & {
  treePath: string;
  name: string;
  object: ObjectRef;
  viewer: RefObject<ViewerHandle | null>;
}) {
  const go = useNavigator();
  const [place, setPlace] = useState({ slide: 1, count: 0 });
  const threads = useThreads(task.id, artifact.id, records);
  const source = useMemo(
    () => ({
      artifactId: artifact.id,
      treePath,
      manifest: { files: { [name]: object } },
    }),
    [artifact.id, treePath, name, object],
  );
  const placed = useMemo(
    (): readonly ViewerPin[] =>
      !latest
        ? []
        : threads.flatMap(({ threadId: id, resolved, data }) =>
            data.anchorKind !== "element" ||
            data.elementId === undefined ||
            !data.elementId.startsWith(`${sha256}:`)
              ? []
              : [
                  {
                    threadId: id,
                    label: "",
                    page: data.artboard ?? "",
                    elementId: data.elementId,
                    resolved,
                  },
                ],
          ),
    [latest, sha256, threads],
  );
  const { pins, onReady, onLeave } = usePins({
    artifactId: artifact.id,
    threadId,
    placed,
    viewer,
    reach: always,
  });
  useEffect(
    () => viewer.current?.send({ type: "commenting", on: asking }),
    [asking, viewer],
  );

  function hear(event: ViewerEvent): void {
    switch (event.type) {
      case "status":
        if (event.status !== "ready") {
          onLeave();
          return;
        }
        viewer.current?.send({ type: "commenting", on: asking });
        onReady();
        return;
      case "slide":
        setPlace(event);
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
          onSent: onAsked,
        });
        return;
      case "media-failed":
      case "unreachable":
        onFail();
    }
  }

  return (
    <View style={common.fill}>
      <ArtifactViewer
        ref={viewer}
        remote={remote}
        epicId={task.id}
        source={source}
        scrolls
        turn="screen"
        outside={nothing}
        view={() => ({ kind: "slides", file: object, pins })}
        onEvent={hear}
      />
      <PageNumber
        unit="slide"
        page={place.slide}
        count={place.count}
        onGo={(slide) => viewer.current?.send({ type: "go-to", slide })}
      />
      {asking && (
        <Notice
          text="Tap something on a slide to comment on it."
          onDone={onAsked}
        />
      )}
    </View>
  );
}
