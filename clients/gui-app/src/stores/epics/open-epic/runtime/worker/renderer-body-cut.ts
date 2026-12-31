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

/** One ordered chain of immutable Yjs frames, shared by successive cuts. */
export interface RendererBodyBasis {
  readonly authority?: object | undefined;
  readonly update: Uint8Array;
  readonly previous: RendererBodyBasis | null;
  /** As {@link ArtifactBodyReplaySource.restored}, for the edit typed on it. */
  readonly restored?: true | undefined;
  /** As {@link ArtifactBodyReplaySource.knownSeq}, for the edit typed on it. */
  readonly knownSeq?: number | undefined;
}

export interface CapturedRendererBodyCut extends ArtifactBodyReplaySource {
  readonly rawUpdate: Uint8Array;
}

export type RendererBodyCutState =
  | "pending"
  | "worker-owned"
  | "recoverable"
  | "retired";

/** An owed renderer edit as typed: its document, the history it was typed on, and its bytes. */
interface HeldRendererEdit {
  readonly docGuid: string;
  readonly basis: RendererBodyBasis;
  readonly update: Uint8Array;
}

export interface RendererBodyCutRef {
  readonly archived?: true;
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly cutId: CutId;
  readonly attachment: AttachmentId;
  readonly sequence: number;
  readonly capture: () => CapturedRendererBodyCut | null;
  readonly captureWith?: (
    reader: AcknowledgedBodyCutReader,
  ) => CapturedRendererBodyCut | null;
  /** The renderer edit while it is owed; an archive has none. */
  readonly readHeld?: () => HeldRendererEdit | null;
  readonly isOwed: () => boolean;
  readonly state: () => RendererBodyCutState;
  readonly workerAttachment: () => AttachmentId | null;
  readonly retire: () => void;
}

/** The document an edit was made in, while it is owed. */
export function cutDocument(cut: RendererBodyCutRef): string | undefined {
  return cut.archived
    ? cut.capture()?.sourceDocGuid
    : cut.readHeld?.()?.docGuid;
}

/** The {@link ArtifactBodyReplaySource.knownSeq} of a cut, while it is owed. */
export function cutKnownSeq(cut: RendererBodyCutRef): number | undefined {
  return cut.archived
    ? cut.capture()?.knownSeq
    : cut.readHeld?.()?.basis.knownSeq;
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
  if (Y.equalSnapshots(proof.base, proof.local)) return null;
  let held: CapturedRendererBodyCut | null = {
    ...source,
    rawUpdate:
      source.workerUpdate ??
      Y.diffUpdate(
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

export function encodeRendererBasis(basis: RendererBodyBasis): Uint8Array {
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
      knownSeq: basis.knownSeq,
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
    restored: basis.restored,
    knownSeq: basis.knownSeq,
  };
}

/** The immutable before/after pair and its exact delta, captured in one forward read. */
export class SequentialRendererCut implements CapturedRendererBodyCut {
  readonly baseUpdate: Uint8Array;
  readonly localUpdate: Uint8Array;
  readonly restored?: true | undefined;
  readonly knownSeq?: number | undefined;

  constructor(
    readonly sourceDocGuid: string,
    readonly includedLocalSequence: number,
    readonly rawUpdate: Uint8Array,
    interval: Pick<
      ArtifactBodyReplaySource,
      "baseUpdate" | "localUpdate" | "restored" | "knownSeq"
    >,
  ) {
    this.baseUpdate = interval.baseUpdate;
    this.localUpdate = interval.localUpdate;
    this.restored = interval.restored;
    this.knownSeq = interval.knownSeq;
  }
}

/** Reuses the previous endpoint while reading one sequence of immutable editor frames. */
export class AcknowledgedBodyCutReader {
  private last: {
    basis: RendererBodyBasis;
    update: Uint8Array;
    doc: Y.Doc;
    endpoint: Uint8Array;
  } | null = null;
  private readonly captured = new WeakMap<
    RendererBodyCutRef,
    CapturedRendererBodyCut
  >();

  destroy(): void {
    this.last?.doc.destroy();
    this.last = null;
  }

  /** A cut's capture depends only on its immutable basis and update, so it is
   * read once for as long as the cut is owed. */
  captureCut(cut: RendererBodyCutRef): CapturedRendererBodyCut | null {
    if (cut.captureWith === undefined) return cut.capture();
    const known = this.captured.get(cut);
    if (known !== undefined && cut.isOwed()) return known;
    const source = cut.captureWith(this);
    if (source !== null) this.captured.set(cut, source);
    return source;
  }

  capture(
    docGuid: string,
    sequence: number,
    basis: RendererBodyBasis,
    update: Uint8Array,
  ): CapturedRendererBodyCut {
    const last = this.last;
    const pending: Uint8Array[] = [];
    let frame: RendererBodyBasis | null = basis;
    while (
      frame !== null &&
      !(
        last !== null &&
        frame.previous === last.basis &&
        frame.update === last.update
      )
    ) {
      pending.push(frame.update);
      frame = frame.previous;
    }
    // A compacted basis or a different displayed history starts its own document.
    const doc =
      frame !== null && last !== null ? last.doc : new Y.Doc({ gc: false });
    if (last !== null && last.doc !== doc) last.doc.destroy();
    for (let index = pending.length - 1; index >= 0; index--)
      Y.applyUpdate(doc, pending[index]);
    const baseUpdate =
      doc === last?.doc && pending.length === 0
        ? last.endpoint
        : Y.encodeStateAsUpdate(doc);
    Y.applyUpdate(doc, update);
    const endpoint = Y.encodeStateAsUpdate(doc);
    this.last = { basis, update, doc, endpoint };
    return new SequentialRendererCut(docGuid, sequence, update, {
      baseUpdate,
      localUpdate: endpoint,
      restored: basis.restored,
      knownSeq: basis.knownSeq,
    });
  }
}

type WorkerCarryBody = ArtifactBodyCarryManifest["bodies"][number];
type CapturedCarryBody = WorkerCarryBody & {
  readonly rendererCuts?: readonly RendererBodyCutRef[];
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
    cut.cutId !== capture.cutId
  )
    return undefined;
  return cut;
}

export interface CapturedBodyCarryManifest extends ArtifactBodyCarryManifest {
  readonly bodies: readonly CapturedCarryBody[];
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

/** Worker-only edits and renderer captures retain their separate ownership
 * even if their bytes coincide on one copy of the document. */
export function combineBodyCutCaptures(
  manifest: ArtifactBodyCarryManifest,
  rendererCuts: readonly RendererBodyCutRef[],
): CapturedBodyCarryManifest {
  const reader = new AcknowledgedBodyCutReader();
  try {
    return combineBodyCutCapturesWith(reader, manifest, rendererCuts);
  } finally {
    reader.destroy();
  }
}

/** As `combineBodyCutCaptures`, reading each owed cut once across calls. */
export function combineBodyCutCapturesWith(
  reader: AcknowledgedBodyCutReader,
  manifest: ArtifactBodyCarryManifest,
  rendererCuts: readonly RendererBodyCutRef[],
): CapturedBodyCarryManifest {
  const bodies: CapturedCarryBody[] = manifest.bodies.map((body) => {
    const backup = rendererCuts.find(
      (cut) =>
        cut.archived === true &&
        cut.artifactId === body.artifactId &&
        cut.cutId === body.cutId &&
        cut.sequence === body.source.includedLocalSequence,
    );
    return backup === undefined ? body : { ...body, rendererCuts: [backup] };
  });
  for (const cut of rendererCuts) {
    if (
      cut.archived === true &&
      bodies.some((body) => body.rendererCuts?.includes(cut))
    )
      continue;
    const source = reader.captureCut(cut);
    if (source === null) continue;
    bodies.push({
      artifactId: cut.artifactId,
      cutId: cut.cutId,
      source,
      rendererCuts: [cut],
    });
  }
  bodies.sort(
    (left, right) =>
      left.source.includedLocalSequence - right.source.includedLocalSequence,
  );
  return { ...manifest, bodies };
}
