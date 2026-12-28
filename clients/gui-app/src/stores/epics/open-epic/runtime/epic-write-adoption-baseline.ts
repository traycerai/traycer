import { z } from "zod";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import type { ArtifactProjection, ArtifactsSlice } from "../types";
import {
  applyPendingOverlayToArtifacts,
  type PendingArtifactDelete,
  type PendingReparent,
} from "../pending-metadata-overlay";
import type { EpicWriteCommandIntent } from "./epic-write-command";

const taskIdSchema = z.string().min(1);

const artifactIdentitySchema = z.object({
  id: z.string().min(1),
  kind: getRecordSchema(commonRecordRegistry, "epic-artifact-kind", "latest"),
  createdAt: z.number().positive(),
});

const parentIdSchema = z.string().min(1).nullable();
const statusSchema = getRecordSchema(
  commonRecordRegistry,
  "ticket-status",
  "latest",
);
const deleteIdentitySchema = artifactIdentitySchema.extend({
  createdAt: z.number().nonnegative(),
});
const cascadeMemberSchema = z.object({
  artifact: deleteIdentitySchema,
  parentId: parentIdSchema,
});

const baselineSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("update-epic-title"),
    taskId: taskIdSchema,
    title: z.string(),
  }),
  z.object({
    kind: z.literal("rename-artifact"),
    taskId: taskIdSchema,
    artifact: artifactIdentitySchema,
    title: z.string(),
  }),
  z.object({
    kind: z.literal("update-artifact-status"),
    taskId: taskIdSchema,
    artifact: artifactIdentitySchema,
    status: statusSchema,
  }),
  z.object({
    kind: z.literal("reparent-artifact"),
    taskId: taskIdSchema,
    artifact: artifactIdentitySchema,
    parentId: parentIdSchema,
    destination: artifactIdentitySchema.nullable(),
  }),
  z.object({
    kind: z.literal("delete-artifact"),
    taskId: taskIdSchema,
    artifact: deleteIdentitySchema,
    parentId: parentIdSchema,
    descendants: z.array(cascadeMemberSchema),
  }),
]);

export type EpicWriteAdoptionBaseline = z.infer<typeof baselineSchema>;
export type StructuralAdoptionBaseline = Extract<
  EpicWriteAdoptionBaseline,
  { kind: "reparent-artifact" | "delete-artifact" }
>;
export type DeleteAdoptionWitness = Extract<
  StructuralAdoptionBaseline,
  { kind: "delete-artifact" }
>;
export type StructuralWriteIntent = Extract<
  EpicWriteCommandIntent,
  { kind: StructuralAdoptionBaseline["kind"] }
>;
type StructuralOverlay = PendingArtifactDelete | PendingReparent;

export interface DependentAdoptionProof {
  readonly kind: "dependent";
  readonly witness: StructuralAdoptionBaseline;
  readonly predecessorIds: readonly string[];
}

/**
 * An unsent index-lane write's proof is the enqueue evidence its intent
 * carries (`LaneWriteAdmission`): the artifact it was made on, the field's
 * value and, for a move, the destination path, as raw rows showed them
 * before the queue stamped it. This only says that evidence is complete; it
 * is never rewritten.
 */
export interface LaneAdoptionProof {
  readonly kind: "lane";
  /**
   * Evidence apart from the intent: the values that earlier writes of the
   * same field on the same artifact set once they committed, while this one
   * waited. The field may show any of them when this write goes out.
   */
  readonly confirmedTargets: readonly (string | number | null)[];
}

const confirmedTargetsSchema = z.array(
  z.union([z.string(), z.number(), z.null()]),
);

export type EpicWriteAdoptionProof =
  | EpicWriteAdoptionBaseline
  | DependentAdoptionProof
  | LaneAdoptionProof;

export interface ConfirmedStructuralWrite {
  readonly intent: StructuralWriteIntent;
  readonly witness: StructuralAdoptionBaseline;
  readonly unchangedSinceSend: boolean;
}

type ArtifactIdentity = z.infer<typeof artifactIdentitySchema>;
type CascadeMember = z.infer<typeof cascadeMemberSchema>;

export function readEpicWriteAdoptionBaseline(
  value: unknown,
): EpicWriteAdoptionBaseline | null {
  const parsed = baselineSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function isStructuralBaseline(
  baseline: EpicWriteAdoptionBaseline | null,
): baseline is StructuralAdoptionBaseline {
  return (
    baseline?.kind === "reparent-artifact" ||
    baseline?.kind === "delete-artifact"
  );
}

export function readEpicWriteAdoptionProof(
  value: unknown,
): EpicWriteAdoptionProof | null {
  if (typeof value !== "object" || value === null) {
    return readEpicWriteAdoptionBaseline(value);
  }
  const kind: unknown = Reflect.get(value, "kind");
  if (kind === "lane") {
    const targets = confirmedTargetsSchema.safeParse(
      Reflect.get(value, "confirmedTargets"),
    );
    return targets.success
      ? { kind: "lane", confirmedTargets: targets.data }
      : null;
  }
  if (kind !== "dependent") return readEpicWriteAdoptionBaseline(value);
  const witness = readEpicWriteAdoptionBaseline(Reflect.get(value, "witness"));
  const predecessors = z
    .array(z.string().min(1))
    .min(1)
    .safeParse(Reflect.get(value, "predecessorIds"));
  if (!isStructuralBaseline(witness) || !predecessors.success) return null;
  return new Set(predecessors.data).size === predecessors.data.length
    ? { kind: "dependent", witness, predecessorIds: predecessors.data }
    : null;
}

export interface EpicWriteAdoptionRawState {
  readonly taskId: string;
  readonly title: string;
  readonly artifacts: ArtifactsSlice;
}

export function applyStructuralAdoptionOverlay(
  raw: EpicWriteAdoptionRawState,
  overlay: StructuralOverlay,
): EpicWriteAdoptionRawState {
  return {
    ...raw,
    artifacts: applyPendingOverlayToArtifacts(
      raw.artifacts,
      new Map([[overlay.requestId, overlay]]),
    ),
  };
}

export function captureDependentAdoptionProof(
  raw: EpicWriteAdoptionRawState,
  displayed: EpicWriteAdoptionRawState,
  intent: StructuralWriteIntent,
  earlier: readonly StructuralOverlay[],
): DependentAdoptionProof | null {
  const witness = captureAdoptionBaseline(displayed, intent);
  if (!isStructuralBaseline(witness) || earlier.length === 0) return null;
  if (!matchesDeleteConfirmation(intent, witness)) return null;
  const derivesWitness = (overlays: readonly StructuralOverlay[]) => {
    const projected = overlays.reduce(applyStructuralAdoptionOverlay, raw);
    const candidate = captureAdoptionBaseline(projected, intent);
    return candidate !== null && matchesAdoptionBaseline(witness, candidate);
  };
  if (!derivesWitness(earlier)) return null;

  // Remove an earlier write only when the remaining prefix still proves the
  // whole witness. Comparing individual field effects loses moves that make a
  // later destination eligible through a chain of earlier moves.
  let required = [...earlier];
  for (const predecessor of earlier) {
    const remaining = required.filter((entry) => entry !== predecessor);
    if (derivesWitness(remaining)) required = remaining;
  }
  return required.length === 0
    ? null
    : {
        kind: "dependent",
        witness,
        predecessorIds: required.map(({ requestId }) => requestId),
      };
}

type AdoptionArtifact = Pick<
  ArtifactProjection,
  "id" | "kind" | "createdAt" | "title" | "parentId" | "status"
>;

function artifactIdentity(
  row: AdoptionArtifact,
  allowZero: boolean,
): ArtifactIdentity | null {
  if (
    !Number.isFinite(row.createdAt) ||
    row.createdAt < 0 ||
    (!allowZero && row.createdAt === 0) ||
    row.id.length === 0
  ) {
    return null;
  }
  return { id: row.id, kind: row.kind, createdAt: row.createdAt };
}

function readArtifact(
  artifacts: ArtifactsSlice,
  id: string,
): ArtifactProjection | undefined {
  return Object.hasOwn(artifacts.byId, id) ? artifacts.byId[id] : undefined;
}

function destinationIsEligible(
  artifacts: ArtifactsSlice,
  sourceId: string,
  destinationId: string,
): boolean {
  const visited = new Set([sourceId]);
  let id: string | null = destinationId;
  while (id !== null) {
    const row = readArtifact(artifacts, id);
    if (row === undefined || visited.has(id)) return false;
    visited.add(id);
    id = row.parentId;
  }
  return true;
}

function reparentBaseline(
  raw: EpicWriteAdoptionRawState,
  row: AdoptionArtifact,
  artifact: ArtifactIdentity,
  parentId: string | null,
): EpicWriteAdoptionBaseline | null {
  if (row.parentId === parentId) return null;
  let destination: ArtifactIdentity | null = null;
  if (parentId !== null) {
    if (!destinationIsEligible(raw.artifacts, row.id, parentId)) return null;
    const destinationRow = readArtifact(raw.artifacts, parentId);
    if (destinationRow === undefined) return null;
    destination = artifactIdentity(destinationRow, false);
    if (destination === null) return null;
  }
  return {
    kind: "reparent-artifact",
    taskId: raw.taskId,
    artifact,
    parentId: row.parentId,
    destination,
  };
}

/** The host cascades through raw artifact parent links, including unrendered descendants. */
function captureCascade(
  artifacts: ArtifactsSlice,
  rootId: string,
): CascadeMember[] | null {
  const children = new Map<string, AdoptionArtifact[]>();
  for (const id of artifacts.allIds) {
    const row = artifacts.byId[id];
    if (row.parentId === null) continue;
    const siblings = children.get(row.parentId);
    if (siblings === undefined) children.set(row.parentId, [row]);
    else siblings.push(row);
  }

  const descendants: CascadeMember[] = [];
  const queue = [rootId];
  const visited = new Set(queue);
  for (const parentId of queue) {
    for (const child of children.get(parentId) ?? []) {
      if (visited.has(child.id)) return null;
      const artifact = artifactIdentity(child, true);
      if (artifact === null) return null;
      visited.add(child.id);
      queue.push(child.id);
      descendants.push({ artifact, parentId });
    }
  }
  descendants.sort((left, right) => {
    if (left.artifact.id === right.artifact.id) return 0;
    return left.artifact.id < right.artifact.id ? -1 : 1;
  });
  return descendants;
}

function artifactBaseline(
  raw: EpicWriteAdoptionRawState,
  intent: Exclude<EpicWriteCommandIntent, { kind: "update-epic-title" }>,
  row: AdoptionArtifact,
  artifact: ArtifactIdentity,
): EpicWriteAdoptionBaseline | null {
  const taskId = raw.taskId;
  switch (intent.kind) {
    case "rename-artifact": {
      const title = intent.title.trim();
      if (title.length === 0 || row.title === title) return null;
      return { kind: intent.kind, taskId, artifact, title: row.title };
    }
    case "update-artifact-status": {
      if (row.kind !== intent.artifactType || row.status === intent.status) {
        return null;
      }
      const status = statusSchema.safeParse(row.status);
      if (!status.success) return null;
      return { kind: intent.kind, taskId, artifact, status: status.data };
    }
    case "reparent-artifact":
      return reparentBaseline(raw, row, artifact, intent.parentId);
    case "delete-artifact": {
      const descendants = captureCascade(raw.artifacts, row.id);
      if (descendants === null) return null;
      return {
        kind: intent.kind,
        taskId,
        artifact,
        parentId: row.parentId,
        descendants,
      };
    }
  }
}

export function captureAdoptionBaseline(
  raw: EpicWriteAdoptionRawState,
  intent: EpicWriteCommandIntent,
): EpicWriteAdoptionBaseline | null {
  if (intent.kind === "update-epic-title") {
    const title = intent.title.trim();
    if (title.length === 0 || title === raw.title) return null;
    return { kind: intent.kind, taskId: raw.taskId, title: raw.title };
  }
  const row = readArtifact(raw.artifacts, intent.artifactId);
  if (row === undefined) return null;
  const artifact = artifactIdentity(row, intent.kind === "delete-artifact");
  return artifact === null
    ? null
    : artifactBaseline(raw, intent, row, artifact);
}

export function captureDeleteConfirmation({
  taskId,
  artifactId,
  artifacts,
}: {
  readonly taskId: string;
  readonly artifactId: string;
  readonly artifacts: ArtifactsSlice | null;
}): { readonly confirmedWitness?: DeleteAdoptionWitness | null } {
  if (artifacts === null) return {};
  const witness = captureAdoptionBaseline(
    { taskId, title: "", artifacts },
    { kind: "delete-artifact", artifactId },
  );
  return {
    confirmedWitness: witness?.kind === "delete-artifact" ? witness : null,
  };
}

export function matchesDeleteConfirmation(
  intent: EpicWriteCommandIntent,
  baseline: EpicWriteAdoptionBaseline,
): boolean {
  if (
    intent.kind !== "delete-artifact" ||
    intent.confirmedWitness === undefined
  ) {
    return true;
  }
  return (
    intent.confirmedWitness !== null &&
    matchesAdoptionBaseline(intent.confirmedWitness, baseline)
  );
}

function sameArtifact(
  left: ArtifactIdentity,
  right: ArtifactIdentity,
): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.createdAt === right.createdAt
  );
}

function sameDestination(
  left: ArtifactIdentity | null,
  right: ArtifactIdentity | null,
): boolean {
  if (left === null || right === null) return left === right;
  return sameArtifact(left, right);
}

function sameCascade(
  left: readonly CascadeMember[],
  right: readonly CascadeMember[],
): boolean {
  return (
    left.length === right.length &&
    left.every((member, index) => {
      const other = right[index];
      return (
        member.parentId === other.parentId &&
        sameArtifact(member.artifact, other.artifact)
      );
    })
  );
}

export function matchesAdoptionBaseline(
  original: EpicWriteAdoptionBaseline,
  current: EpicWriteAdoptionBaseline,
): boolean {
  if (original.taskId !== current.taskId) return false;
  if (original.kind === "update-epic-title") {
    return (
      current.kind === "update-epic-title" && original.title === current.title
    );
  }
  if (current.kind === "update-epic-title") return false;
  if (!sameArtifact(original.artifact, current.artifact)) return false;
  switch (original.kind) {
    case "rename-artifact":
      return current.kind === original.kind && original.title === current.title;
    case "update-artifact-status":
      return (
        current.kind === original.kind && original.status === current.status
      );
    case "reparent-artifact":
      return (
        current.kind === original.kind &&
        original.parentId === current.parentId &&
        sameDestination(original.destination, current.destination)
      );
    case "delete-artifact":
      return (
        current.kind === original.kind &&
        original.parentId === current.parentId &&
        sameCascade(original.descendants, current.descendants)
      );
  }
}
