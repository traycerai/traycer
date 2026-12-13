import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { request } from "../create/creation";
import type { ComputerClient, Task } from "../../client";

export type Source = { remote: ComputerClient["remote"]; task: Task };
export type Live = NonNullable<Source["remote"]>;

type ReadMethod =
  | "worktree.listBindingsForEpic"
  | "workspace.listFileTree"
  | "workspace.readFile"
  | "git.listChangedFiles"
  | "git.getFileDiff"
  | "pr.getLocalDiffSummary"
  | "pr.getLocalFileDiff"
  | "epic.listCollaborators"
  | "epic.listCloudChats"
  | "epic.searchArtifacts"
  | "epic.artifactVersions.list"
  | "epic.artifactVersions.getBlob"
  | "epic.listHtmlArtifactVersions"
  | "epic.listFileArtifactVersions"
  | "epic.readArtifactObject"
  | "epic.deletedArtifacts.list"
  | "epic.deletedArtifacts.read";

export function read<M extends ReadMethod>(
  remote: Live,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
): Promise<ResponseOfMethod<HostRpcRegistry, M>> {
  return request(remote, method, params);
}
