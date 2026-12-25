import { supportsArtifactComments } from "@/lib/comments/artifact-comment-kind";
import { useEffect, useState } from "react";
import { connectionOf } from "../../../live/sample/host/connection";
import { Loading } from "../../appearance";
import { EmptyState } from "../../parts";
import { useNavigator, useStage, type TaskRef } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import type { Artifact } from "../records";
import { CanvasArtifact } from "./CanvasArtifact";
import { isMarkdownRecord } from "./export";
import { FileArtifact } from "./FileArtifact";
import { HtmlArtifact } from "./HtmlArtifact";
import { artifactsSlice, useAskedComments, useTaskArtifacts } from "./live";
import { MarkdownArtifact } from "./MarkdownArtifact";
import { wasDeletedHere } from "./writes";

/** How long a record that is not listed yet, as a new one is, may take. */
const ARRIVAL_MS = 8_000;

/** One artifact as a whole screen, whatever its kind. */
export function ArtifactScreen({
  task,
  artifactId,
  threadId,
  commenting,
}: {
  task: TaskRef;
  artifactId: string;
  /** The comment to land on. */
  threadId: string | null;
  /** A page opens ready for a tap on what to comment on. */
  commenting: boolean;
}) {
  const go = useNavigator();
  const active = useScreenActive();
  const remote = connectionOf(useStage().computer);
  const { status, records } = useTaskArtifacts(remote, task);
  const found = records?.artifacts.find(({ id }) => id === artifactId);
  const [last, setLast] = useState<Artifact | null>(null);
  const [late, setLate] = useState(false);
  if (found !== undefined && found !== last) setLast(found);

  const discussed =
    active &&
    records !== null &&
    found !== undefined &&
    supportsArtifactComments(artifactsSlice(records).byId[artifactId]);
  useAskedComments(remote, task.id, artifactId, discussed ? found.kind : null);

  const listed = found !== undefined;
  const ready = status === "ready";
  useEffect(() => {
    if (listed || !ready) return;
    const timer = setTimeout(() => setLate(true), ARRIVAL_MS);
    return () => clearTimeout(timer);
  }, [listed, ready]);
  const closes =
    ready && !listed && last !== null && active && wasDeletedHere(artifactId);
  useEffect(() => {
    if (closes) go.back();
  }, [closes, go]);

  if (remote === null || records === null || found === undefined) {
    if (status === "failed")
      return (
        <EmptyState
          symbol="wifi.slash"
          title="Couldn’t load this artifact."
          detail="Reconnect to its computer, then open it again."
        />
      );
    if (ready && last !== null)
      return <EmptyState symbol="trash" title="This artifact was deleted." />;
    if (ready && late)
      return <EmptyState symbol="doc" title="Artifact unavailable." />;
    return <Loading label="Loading artifact" />;
  }
  const view = { remote, task, records };
  const shared = { ...view, threadId };
  if (isMarkdownRecord(found))
    return <MarkdownArtifact {...shared} artifact={found} />;
  switch (found.kind) {
    case "html":
      return (
        <HtmlArtifact {...shared} artifact={found} asksWhere={commenting} />
      );
    case "canvas":
      return <CanvasArtifact {...shared} artifact={found} />;
    case "file":
      return <FileArtifact {...shared} artifact={found} />;
  }
}
