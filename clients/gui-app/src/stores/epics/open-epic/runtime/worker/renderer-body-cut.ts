import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
  AttachmentId,
  CutId,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import { snapshotContainsBodyUpdate } from "../body-update-coverage";

/** One ordered chain of immutable Yjs frames, shared by successive cuts. */
export interface RendererBodyBasis {
  readonly update: Uint8Array;
  readonly previous: RendererBodyBasis | null;
}

interface CapturedRendererBodyCut extends ArtifactBodyReplaySource {
  readonly rawUpdate: Uint8Array;
}

export type RendererBodyCutState =
  | "pending"
  | "worker-owned"
  | "recoverable"
  | "retired";

export interface RendererBodyCutRef {
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly cutId: CutId;
  readonly attachment: AttachmentId;
  readonly sequence: number;
  readonly capture: () => CapturedRendererBodyCut | null;
  readonly isOwed: () => boolean;
  readonly state: () => RendererBodyCutState;
  readonly retire: () => void;
}

export type RendererBodyCutEvent =
  | {
      readonly kind: "owed" | "covered";
      readonly cut: RendererBodyCutRef;
    }
  | {
      readonly kind: "capture-ready";
      readonly artifactId: string;
      readonly binding: WriteBinding;
    }
  | { readonly kind: "fenced"; readonly binding: WriteBinding };

export function captureRendererBodyCut(
  docGuid: string,
  sequence: number,
  basis: RendererBodyBasis,
  update: Uint8Array,
): CapturedRendererBodyCut {
  const frames: Uint8Array[] = [];
  let current: RendererBodyBasis | null = basis;
  while (current !== null) {
    frames.push(current.update);
    current = current.previous;
  }
  frames.reverse();
  const baseUpdate = frames.length === 1 ? frames[0] : Y.mergeUpdates(frames);
  return {
    rawUpdate: update,
    sourceDocGuid: docGuid,
    includedLocalSequence: sequence,
    baseUpdate,
    localUpdate: Y.mergeUpdates([baseUpdate, update]),
  };
}

type WorkerCarryBody = ArtifactBodyCarryManifest["bodies"][number];
type CapturedCarryBody = WorkerCarryBody & {
  readonly rendererCuts?: readonly RendererBodyCutRef[];
};

export interface CapturedBodyCarryManifest extends ArtifactBodyCarryManifest {
  readonly bodies: readonly CapturedCarryBody[];
}

interface SourceSnapshots {
  readonly base: Y.Snapshot;
  readonly local: Y.Snapshot;
}

function sourceSnapshots(source: ArtifactBodyReplaySource): SourceSnapshots {
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    Y.applyUpdate(base, source.baseUpdate);
    Y.applyUpdate(local, source.localUpdate);
    return { base: Y.snapshot(base), local: Y.snapshot(local) };
  } finally {
    base.destroy();
    local.destroy();
  }
}

/** Attach each renderer proof to at most one worker cut, or carry it itself. */
export function combineBodyCutCaptures(
  manifest: ArtifactBodyCarryManifest,
  rendererCuts: readonly RendererBodyCutRef[],
): CapturedBodyCarryManifest {
  const bodies: CapturedCarryBody[] = [...manifest.bodies];
  const snapshots = new Map<WorkerCarryBody, SourceSnapshots>();
  for (const cut of rendererCuts) {
    const captured = cut.capture();
    if (captured === null) continue;
    const { rawUpdate, ...source } = captured;
    const worker = manifest.bodies.find((body) => {
      if (
        body.artifactId !== cut.artifactId ||
        body.source.sourceDocGuid !== source.sourceDocGuid
      ) {
        return false;
      }
      const proof = snapshots.get(body) ?? sourceSnapshots(body.source);
      snapshots.set(body, proof);
      return (
        snapshotContainsBodyUpdate(proof.local, rawUpdate) &&
        !snapshotContainsBodyUpdate(proof.base, rawUpdate)
      );
    });
    if (worker !== undefined) {
      const index = bodies.findIndex(
        (body) =>
          body.artifactId === worker.artifactId &&
          body.source === worker.source,
      );
      const body = bodies[index];
      bodies[index] = {
        ...body,
        rendererCuts: [...(body.rendererCuts ?? []), cut],
      };
      continue;
    }
    const next = bodies.findIndex(
      (body) =>
        body.artifactId === cut.artifactId &&
        body.source.includedLocalSequence > cut.sequence,
    );
    bodies.splice(next < 0 ? bodies.length : next, 0, {
      artifactId: cut.artifactId,
      cutId: cut.cutId,
      source,
      rendererCuts: [cut],
    });
  }
  return { ...manifest, bodies };
}
