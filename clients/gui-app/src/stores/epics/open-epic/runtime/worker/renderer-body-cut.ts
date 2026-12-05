import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
  AttachmentId,
  OwedSource,
  CutId,
  CutUse,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import { snapshotContainsBodyUpdate } from "../body-update-coverage";

/** One ordered chain of immutable Yjs frames, shared by successive cuts. */
export interface RendererBodyBasis {
  readonly authority?: object | undefined;
  readonly update: Uint8Array;
  readonly previous: RendererBodyBasis | null;
}

export interface CapturedRendererBodyCut extends ArtifactBodyReplaySource {
  readonly rawUpdate: Uint8Array;
}

export type RendererBodyCutState =
  | "pending"
  | "worker-owned"
  | "recoverable"
  | "retired";

export interface RendererBodyCutRef {
  readonly archived?: true;
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly cutId: CutId;
  readonly attachment: AttachmentId;
  readonly sequence: number;
  readonly capture: () => CapturedRendererBodyCut | null;
  readonly isOwed: () => boolean;
  readonly state: () => RendererBodyCutState;
  readonly workerAttachment: () => AttachmentId | null;
  readonly retire: () => void;
}

/** Keep an archive that cannot be reconstructed from the renderer edits after worker loss. */
export function archiveBodyCut(
  source: OwedSource,
  cuts: readonly RendererBodyCutRef[],
  owner: { artifactId: string; binding: WriteBinding; target: AttachmentId },
): RendererBodyCutRef | null {
  const archiveId = source.archiveId ?? source.cutId;
  if (
    cuts.some(
      (cut) =>
        cut.archived &&
        cut.cutId === archiveId &&
        cut.sequence === source.includedLocalSequence,
    )
  )
    return null;
  const proof = sourceSnapshots(source);
  if (!proof.complete) throw new Error("Incomplete archive body history");
  const represented = new Y.Doc();
  try {
    Y.applyUpdate(represented, source.baseUpdate);
    for (const cut of cuts) {
      const captured = cut.capture();
      if (
        captured?.sourceDocGuid === source.sourceDocGuid &&
        snapshotContainsBodyUpdate(proof.local, captured.rawUpdate)
      )
        Y.applyUpdate(represented, captured.rawUpdate);
    }
    if (Y.equalSnapshots(Y.snapshot(represented), proof.local)) return null;
  } finally {
    represented.destroy();
  }
  let held: CapturedRendererBodyCut | null = {
    ...source,
    rawUpdate: Y.diffUpdate(
      source.localUpdate,
      Y.encodeStateVectorFromUpdate(source.baseUpdate),
    ),
  };
  return {
    archived: true,
    artifactId: owner.artifactId,
    binding: owner.binding,
    cutId: archiveId,
    attachment: source.sourceAttachment ?? source.cutId,
    sequence: source.includedLocalSequence,
    capture: () => held,
    isOwed: () => held !== null,
    state: () => (held === null ? "retired" : "worker-owned"),
    workerAttachment: () => owner.target,
    retire: () => {
      held = null;
    },
  };
}

export type RendererBodyCutEvent =
  | {
      readonly kind: "archives-covered";
      readonly artifactId: string;
      readonly binding: WriteBinding;
      readonly uses: readonly CutUse[];
    }
  | {
      readonly kind: "owed" | "covered";
      readonly cut: RendererBodyCutRef;
    }
  | {
      readonly kind: "capture-ready";
      readonly artifactId: string;
      readonly binding: WriteBinding;
      /** A source acknowledgement changed the evidence used by a proof. */
      readonly proofChanged?: boolean;
    }
  | { readonly kind: "fenced"; readonly binding: WriteBinding }
  /**
   * A named room's install was refused for content this app cannot read
   * (`content` names it) while the room owes body work, or, with a null
   * `content`, a later install succeeded.
   */
  | {
      readonly kind: "unreadable";
      readonly artifactId: string;
      readonly binding: WriteBinding;
      readonly content: string | null;
    };

function encodeRendererBasis(basis: RendererBodyBasis): Uint8Array {
  const frames: Uint8Array[] = [];
  let current: RendererBodyBasis | null = basis;
  while (current !== null) {
    frames.push(current.update);
    current = current.previous;
  }
  frames.reverse();
  return frames.length === 1 ? frames[0] : Y.mergeUpdates(frames);
}

export function compactRendererBodyBasis(
  basis: RendererBodyBasis,
): RendererBodyBasis {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, encodeRendererBasis(basis));
    if (
      scratch.store.pendingStructs !== null ||
      scratch.store.pendingDs !== null
    )
      return basis;
    return {
      authority: basis.authority,
      update: Y.encodeStateAsUpdate(scratch),
      previous: null,
    };
  } finally {
    scratch.destroy();
  }
}

export function captureRendererBodyCut(
  docGuid: string,
  sequence: number,
  basis: RendererBodyBasis,
  update: Uint8Array,
): CapturedRendererBodyCut {
  const baseUpdate = encodeRendererBasis(basis);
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
  readonly equivalentRendererCut?: RendererBodyCutRef;
  readonly acknowledged?: true;
};

/** Identify an original renderer cut rather than an aggregate worker capture. */
export function authoredBodyCut(
  capture: CapturedCarryBody,
  binding: WriteBinding,
): RendererBodyCutRef | undefined {
  const cut = capture.rendererCuts?.[0];
  if (
    capture.rendererCuts?.length !== 1 ||
    capture.cutId === undefined ||
    cut === undefined ||
    cut.binding !== binding ||
    cut.artifactId !== capture.artifactId ||
    cut.sequence !== capture.source.includedLocalSequence ||
    (cut.cutId !== capture.cutId && capture.equivalentRendererCut !== cut)
  )
    return undefined;
  return cut;
}

export interface CapturedBodyCarryManifest extends ArtifactBodyCarryManifest {
  readonly bodies: readonly CapturedCarryBody[];
  readonly blocked?: "unattributed-order";
}

interface SourceSnapshots {
  readonly base: Y.Snapshot;
  readonly local: Y.Snapshot;
  readonly complete: boolean;
}

function sourceSnapshots(source: ArtifactBodyReplaySource): SourceSnapshots {
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    Y.applyUpdate(base, source.baseUpdate);
    Y.applyUpdate(local, source.localUpdate);
    return {
      base: Y.snapshot(base),
      local: Y.snapshot(local),
      complete: [base, local].every(
        (doc) =>
          doc.store.pendingStructs === null && doc.store.pendingDs === null,
      ),
    };
  } finally {
    base.destroy();
    local.destroy();
  }
}

interface RendererUpdateForReplay {
  readonly source: {
    readonly docGuid: string;
    readonly attachment: AttachmentId;
  };
  readonly sequence: number;
  readonly update: Uint8Array;
}

export function readArchivedRendererSequences(
  sources: readonly OwedSource[],
  updates: readonly RendererUpdateForReplay[],
): ReadonlySet<number> {
  const sequences = new Set<number>();
  for (const source of sources) {
    const matching = updates.filter(
      (edit) =>
        edit.source.docGuid === source.sourceDocGuid &&
        edit.sequence <= source.includedLocalSequence,
    );
    if (matching.length === 0) continue;
    const proof = sourceSnapshots(source);
    for (const edit of matching) {
      if (
        snapshotContainsBodyUpdate(proof.local, edit.update) &&
        (edit.source.attachment === source.sourceAttachment ||
          !snapshotContainsBodyUpdate(proof.base, edit.update))
      ) {
        sequences.add(edit.sequence);
      }
    }
  }
  return sequences;
}

interface RendererCapture {
  readonly cut: RendererBodyCutRef;
  readonly source: ArtifactBodyReplaySource;
  readonly rawUpdate: Uint8Array;
}

function findWorkerCaptures(
  bodies: readonly WorkerCarryBody[],
  captured: RendererCapture,
  snapshots: Map<WorkerCarryBody, SourceSnapshots>,
): WorkerCarryBody[] {
  const { cut, source, rawUpdate } = captured;
  return bodies.filter((body) => {
    if (
      body.artifactId !== cut.artifactId ||
      body.source.sourceDocGuid !== source.sourceDocGuid
    )
      return false;
    const proof = snapshots.get(body) ?? sourceSnapshots(body.source);
    snapshots.set(body, proof);
    return (
      snapshotContainsBodyUpdate(proof.local, rawUpdate) &&
      !snapshotContainsBodyUpdate(proof.base, rawUpdate)
    );
  });
}

function equalRendererRepresentation(
  worker: WorkerCarryBody,
  snapshots: SourceSnapshots | undefined,
  { cut, source }: RendererCapture,
): boolean {
  if (
    worker.cutId === undefined ||
    snapshots?.complete !== true ||
    worker.artifactId !== cut.artifactId ||
    worker.source.sourceDocGuid !== source.sourceDocGuid ||
    worker.source.includedLocalSequence !== cut.sequence ||
    source.includedLocalSequence !== cut.sequence
  ) {
    return false;
  }

  try {
    const original = sourceSnapshots(source);
    return (
      original.complete &&
      Y.equalSnapshots(snapshots.base, original.base) &&
      Y.equalSnapshots(snapshots.local, original.local)
    );
  } catch {
    return false;
  }
}

function attributeWorkerCapture(
  body: WorkerCarryBody,
  contributors: readonly RendererCapture[],
  snapshots: SourceSnapshots | undefined,
): CapturedCarryBody {
  const item = { ...body, rendererCuts: contributors.map(({ cut }) => cut) };
  const original = contributors[0];
  if (
    contributors.length !== 1 ||
    !equalRendererRepresentation(body, snapshots, original)
  ) {
    return item;
  }

  // This records which exact renderer edit the worker item represents. The
  // worker's own cut identity and coverage still travel on the original item.
  return { ...item, equivalentRendererCut: original.cut };
}

function allWorkerEditsAreRepresented(
  worker: WorkerCarryBody,
  contributors: readonly RendererCapture[],
  expected: Y.Snapshot,
): boolean {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, worker.source.baseUpdate);
    for (const { rawUpdate } of contributors) Y.applyUpdate(doc, rawUpdate);
    return (
      doc.store.pendingStructs === null &&
      doc.store.pendingDs === null &&
      Y.equalSnapshots(Y.snapshot(doc), expected)
    );
  } finally {
    doc.destroy();
  }
}

function insertRendererCapture(
  bodies: CapturedCarryBody[],
  { cut, source }: RendererCapture,
): void {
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

/** Attach exact ownership to each worker cut, splitting interleaved edits. */
export function combineBodyCutCaptures(
  manifest: ArtifactBodyCarryManifest,
  rendererCuts: readonly RendererBodyCutRef[],
): CapturedBodyCarryManifest {
  const bodies: CapturedCarryBody[] = [];
  const rendererOnly: RendererCapture[] = [];
  const matches = new Map<WorkerCarryBody, RendererCapture[]>();
  const owner = new Map<RendererBodyCutRef, WorkerCarryBody>();
  const snapshots = new Map<WorkerCarryBody, SourceSnapshots>();
  const ordered = [...rendererCuts].sort((a, b) => a.sequence - b.sequence);
  for (const cut of ordered) {
    const captured = cut.capture();
    if (captured === null) continue;
    const { rawUpdate, ...source } = captured;
    const renderer = { cut, source, rawUpdate };
    const workers = findWorkerCaptures(manifest.bodies, renderer, snapshots);
    // One renderer delta attributed to multiple worker aggregates could be
    // replayed twice. Keep it owed until the aggregates can be disambiguated.
    if (workers.length > 1) {
      return {
        ...manifest,
        bodies: [],
        complete: false,
        bodyComplete: false,
        blocked: "unattributed-order",
      };
    }
    const worker = workers.at(0);
    if (worker === undefined) {
      rendererOnly.push(renderer);
    } else {
      const matching = matches.get(worker) ?? [];
      matching.push(renderer);
      owner.set(cut, worker);
      matches.set(worker, matching);
    }
  }

  const orderedRenderer = [...rendererOnly];
  for (const body of manifest.bodies) {
    const contributors = matches.get(body);
    const first = contributors?.at(0);
    if (first === undefined || contributors === undefined) {
      bodies.push(body);
      continue;
    }

    const lastSequence = Math.max(
      body.source.includedLocalSequence,
      contributors.at(-1)?.cut.sequence ?? 0,
    );
    const interleaved = ordered.some(
      (cut) =>
        cut.artifactId === body.artifactId &&
        cut.isOwed() &&
        owner.get(cut) !== body &&
        cut.sequence > first.cut.sequence &&
        cut.sequence < lastSequence,
    );
    if (!interleaved) {
      bodies.push(
        attributeWorkerCapture(body, contributors, snapshots.get(body)),
      );
      continue;
    }

    const proof = snapshots.get(body);
    // The aggregate would move an earlier renderer edit after the refused
    // one. Split it only if the original cuts account for its whole delta.
    if (
      proof === undefined ||
      !allWorkerEditsAreRepresented(body, contributors, proof.local)
    ) {
      return {
        ...manifest,
        bodies: [],
        complete: false,
        bodyComplete: false,
        blocked: "unattributed-order",
      };
    }
    orderedRenderer.push(...contributors);
  }
  orderedRenderer.sort((a, b) => a.cut.sequence - b.cut.sequence);
  for (const capture of orderedRenderer) insertRendererCapture(bodies, capture);
  return { ...manifest, bodies };
}
