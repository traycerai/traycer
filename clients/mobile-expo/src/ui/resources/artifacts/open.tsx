import { projectedArtifactForLinkPath } from "@/lib/artifacts/projected-artifact-for-link";
import {
  artifactLinkPathRootAgnostic,
  EPIC_ARTIFACT_INDEX_FILENAME,
} from "@traycer/protocol/common/artifact-path";
import { call, type Remote } from "../../../live/directory/rpc";
import type { Navigator, TaskRef } from "../../shell/navigator";
import { ArtifactScreen } from "./ArtifactScreen";
import { artifactsSlice, taskArtifacts } from "./live";

export interface ArtifactTarget {
  readonly artifactId: string;
  /** The comment to land on, or `null` for the artifact itself. */
  readonly threadId: string | null;
}

/** Shows an artifact as a whole screen, over whatever is open. */
export function openArtifact(
  go: Pick<Navigator, "pushRoot">,
  task: TaskRef,
  target: ArtifactTarget,
): void {
  const { id, title } = task;
  go.pushRoot({
    title: "",
    render: () => (
      <ArtifactScreen task={{ id, title }} {...target} commenting={false} />
    ),
  });
}

/** Shows a page as a whole screen, ready for a tap on what to comment on. */
export function openToComment(
  go: Pick<Navigator, "pushRoot">,
  task: TaskRef,
  artifactId: string,
): void {
  const { id, title } = task;
  go.pushRoot({
    title: "",
    render: () => (
      <ArtifactScreen
        task={{ id, title }}
        artifactId={artifactId}
        threadId={null}
        commenting
      />
    ),
  });
}

/**
 * The artifact a path on any computer names, as `…/epics/<id>/artifacts/…`
 * does, or `null` for a path that is not one. Rejects when the computer could
 * not be asked.
 */
export async function artifactAtPath(
  remote: Remote,
  path: string,
): Promise<{ readonly taskId: string; readonly artifactId: string } | null> {
  const place = artifactLinkPathRootAgnostic(
    path.replace(new RegExp(`/${EPIC_ARTIFACT_INDEX_FILENAME}$`), ""),
    null,
  );
  if (place === null) return null;
  const { epicId } = place;
  const { artifact } = await call(
    remote,
    "epic.resolveArtifactByPath",
    { epicId, filePath: path },
    null,
  );
  if (artifact !== null)
    return { taskId: epicId, artifactId: artifact.artifactId };
  const { records } = taskArtifacts(remote, epicId).get();
  const known =
    records &&
    projectedArtifactForLinkPath(artifactsSlice(records), path, epicId);
  return known && { taskId: epicId, artifactId: known.artifactId };
}
