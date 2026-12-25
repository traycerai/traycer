import {
  DEFAULT_EPIC_NODE_NAMES,
  type CreatableArtifactKind,
} from "@/lib/artifacts/node-display";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { ComputerClient } from "../../../client";
import type { Readable } from "../../../live/directory/plane";
import { call, type Remote } from "../../../live/directory/rpc";
import { openTask, type TaskLive } from "../../../live/directory/task";
import { useReadable } from "../../../live/directory/use-readable";
import type { Artifact } from "../records";
import { taskArtifacts, type ArtifactStatus } from "./live";

const NO_TASK: Readable<TaskLive | null> = {
  get: () => null,
  subscribe: () => () => undefined,
};

/** Whether the person may change the task's artifacts. */
export function useCanEdit(computer: ComputerClient, taskId: string): boolean {
  const task = useReadable<TaskLive | null>(
    computer.remote === null ? NO_TASK : openTask(computer, taskId),
  );
  return (
    // The sample's tasks are the person's own.
    computer.simulated !== undefined || grantedRole(task?.role ?? null) !== null
  );
}

export async function createArtifact(
  remote: Remote,
  epicId: string,
  artifactType: CreatableArtifactKind,
): Promise<string> {
  const { artifactId } = await call(
    remote,
    "epic.createArtifact",
    {
      epicId,
      parentId: null,
      artifactType,
      title: DEFAULT_EPIC_NODE_NAMES[artifactType],
    },
    null,
  );
  return artifactId;
}

/** Older computers can only make the markdown kinds. */
export function canCreateCanvas(remote: Remote): boolean {
  const served = remote.unaryVersion("epic.createArtifact");
  return served?.major === 1 && served.minor >= 1;
}

export async function renameArtifact(
  remote: Remote,
  epicId: string,
  artifactId: string,
  title: string,
): Promise<void> {
  const { updated } = await taskArtifacts(remote, epicId).edit(
    artifactId,
    { title },
    call(remote, "epic.renameArtifact", { epicId, artifactId, title }, null),
  );
  if (!updated) throw new Error("Not renamed.");
}

const deleted = new Set<string>();

/** Whether this phone deleted the artifact, so its screen closes by itself. */
export function wasDeletedHere(artifactId: string): boolean {
  return deleted.has(artifactId);
}

export async function deleteArtifact(
  remote: Remote,
  epicId: string,
  artifactId: string,
): Promise<void> {
  const answer = await call(
    remote,
    "epic.deleteArtifact",
    { epicId, artifactId },
    null,
  );
  if (!answer.deleted) throw new Error("Not deleted.");
  deleted.add(artifactId);
}

/** A computer takes the first three. Cancelled is only ever shown. */
export type SettableStatus = Exclude<ArtifactStatus, 3>;

export async function setArtifactStatus(
  remote: Remote,
  epicId: string,
  artifact: Extract<Artifact, { kind: "ticket" | "story" }>,
  status: SettableStatus,
): Promise<void> {
  const { updated } = await taskArtifacts(remote, epicId).edit(
    artifact.id,
    { status },
    call(
      remote,
      "epic.updateArtifactStatus",
      { epicId, artifactId: artifact.id, artifactType: artifact.kind, status },
      null,
    ),
  );
  if (!updated) throw new Error("Not updated.");
}

/** Whether this computer lists deleted artifacts and brings them back. */
export function canRestoreDeleted(remote: Remote): boolean {
  return (
    remote.unaryVersion("epic.deletedArtifacts.list")?.major === 2 &&
    remote.unaryVersion("epic.deletedArtifacts.read")?.major === 2 &&
    remote.unaryVersion("epic.deletedArtifacts.revive")?.major === 2
  );
}
