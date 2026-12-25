import { createArtifactOutsideReferenceResolver } from "@/lib/artifacts/artifact-object-paths";
import type { ArtifactManifestEntry } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { useCallback, useMemo } from "react";
import type { Remote } from "../../../live/directory/rpc";
import { toast } from "../../parts";
import { useNavigator, type TaskRef } from "../../shell/navigator";
import type { Artifact, Records } from "../records";
import { artifactsSlice } from "./live";
import { artifactAtPath, openArtifact } from "./open";

export type Kind = Artifact["kind"];
export type ArtifactOf<K extends Kind> = Extract<Artifact, { kind: K }>;

/** What every kind of artifact is shown from. */
export interface ArtifactViewProps<K extends Kind> {
  readonly remote: Remote;
  readonly task: TaskRef;
  readonly artifact: ArtifactOf<K>;
  readonly records: Records;
}

/** The files the task's other artifacts serve, by their place in its tree. */
export function useOutsideFiles(
  records: Records,
): (path: string) => ArtifactManifestEntry | null {
  return useMemo(() => {
    let resolve: ((path: string) => ArtifactManifestEntry | null) | null = null;
    return (path) => {
      resolve ??= createArtifactOutsideReferenceResolver(
        artifactsSlice(records),
      );
      return resolve(path);
    };
  }, [records]);
}

/** Follows a page's link to a folder of the task's tree. */
export function useFolderLink(
  remote: Remote,
  task: TaskRef,
): (folder: string | null) => void {
  const go = useNavigator();
  const { id, title } = task;
  return useCallback(
    (folder) => {
      const failed = (): void => toast({ message: "Couldn’t open link" });
      if (folder === null) return failed();
      void artifactAtPath(remote, `/epics/${id}/artifacts/${folder}/index.md`)
        .then((found) => {
          if (found === null) failed();
          else
            openArtifact(
              go,
              { id, title },
              { artifactId: found.artifactId, threadId: null },
            );
        })
        .catch(failed);
    },
    [go, id, remote, title],
  );
}
