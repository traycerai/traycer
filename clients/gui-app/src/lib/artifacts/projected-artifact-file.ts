import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { projectedArtifactForLinkPath } from "@/lib/artifacts/projected-artifact-for-link";
import { readArtifactBlob } from "@/lib/files/read-artifact-blob";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

/** A file a task shows, and its contents on request. */
export interface ProjectedArtifactFile {
  readonly byteLength: number;
  readonly read: (signal: AbortSignal) => Promise<Blob>;
}

/**
 * The file task `epicId` shows at artifact path `linkPath`, read through
 * `client` as the file's own tile reads it; `null` when the task shows no
 * file there.
 */
export function projectedArtifactFileForLinkPath(input: {
  readonly artifacts: ArtifactsSlice;
  readonly epicId: string;
  readonly linkPath: string;
  readonly client: HostClient<HostRpcRegistry>;
}): ProjectedArtifactFile | null {
  const { artifacts, client, epicId } = input;
  const found = projectedArtifactForLinkPath(artifacts, input.linkPath, epicId);
  if (found === null || found.kind !== "file") return null;
  const object = artifacts.byId[found.artifactId].object;
  if (object === undefined) return null;
  const readSpan = createHostObjectReader({
    epicId,
    request: (method, params, signal) =>
      client.requestWithSignal(method, params, signal),
  });
  return {
    byteLength: object.byteLength,
    read: (signal) => readArtifactBlob(object, readSpan, signal),
  };
}
