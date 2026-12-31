import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { SequentialRendererCut } from "./renderer-body-cut";
import {
  findUndeclaredBodyContent,
  readArtifactBodyReplayProof,
  undeclaredBodyContentInDoc,
} from "./stage-artifact-body-replay";

export interface BodyCarryInterval {
  readonly before: Y.Snapshot | null;
  readonly after: Y.Snapshot | null;
}

export type BodyCarryIntervals = Pick<
  ReadonlyMap<ArtifactBodyReplaySource, BodyCarryInterval>,
  "get"
>;

interface DocRead {
  readonly snapshot: Y.Snapshot | null;
  readonly unreadable: string | null;
}

/**
 * Reads each immutable source once. A cut that follows the last one read
 * continues the same history document, so a sequence of N cuts costs N reads.
 * What it read lives as long as the source it was read from.
 */
export class BodyCarrySourceReader {
  private readonly cuts = new WeakMap<SequentialRendererCut, DocRead>();
  private readonly bases = new WeakMap<SequentialRendererCut, string | null>();
  private readonly whole = new WeakMap<
    ArtifactBodyReplaySource,
    string | null
  >();
  private readonly read = new WeakMap<
    ArtifactBodyReplaySource,
    BodyCarryInterval
  >();
  private history:
    | { doc: Y.Doc; endpoint: Uint8Array; after: DocRead }
    | undefined;

  constructor(private readonly artifactId: string) {}

  get intervals(): BodyCarryIntervals {
    return this.read;
  }

  /** The content check and placement share the exact immutable intervals of these sources. */
  inspect(sources: readonly ArtifactBodyReplaySource[]): {
    readonly intervals: BodyCarryIntervals;
    readonly unreadable: string | null;
  } {
    let endpoint: Uint8Array | undefined;
    for (const source of sources) {
      let unreadable: string | null;
      if (source instanceof SequentialRendererCut) {
        unreadable =
          (endpoint === source.baseUpdate ? null : this.baseOf(source)) ??
          this.cut(source);
        endpoint = source.localUpdate;
      } else {
        unreadable = this.wholeSource(source);
      }
      if (unreadable !== null) return { intervals: this.read, unreadable };
    }
    return { intervals: this.read, unreadable: null };
  }

  destroy(): void {
    this.history?.doc.destroy();
    this.history = undefined;
  }

  private cut(source: SequentialRendererCut): string | null {
    const known = this.cuts.get(source);
    if (known !== undefined) return known.unreadable;
    const history = this.at(source.baseUpdate);
    const before = history.after.snapshot;
    Y.applyUpdate(history.doc, source.rawUpdate);
    history.after = this.readDoc(history.doc);
    history.endpoint = source.localUpdate;
    this.cuts.set(source, history.after);
    this.read.set(source, { before, after: history.after.snapshot });
    return history.after.unreadable;
  }

  /** What a history starting at this cut's basis finds before the cut. */
  private baseOf(source: SequentialRendererCut): string | null {
    const known = this.bases.get(source);
    if (known !== undefined) return known;
    const verdict = this.at(source.baseUpdate).after.unreadable;
    this.bases.set(source, verdict);
    return verdict;
  }

  private at(update: Uint8Array) {
    if (this.history?.endpoint === update) return this.history;
    this.history?.doc.destroy();
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, update);
    this.history = { doc, endpoint: update, after: this.readDoc(doc) };
    return this.history;
  }

  private wholeSource(source: ArtifactBodyReplaySource): string | null {
    const known = this.whole.get(source);
    if (known !== undefined) return known;
    const verdict =
      findUndeclaredBodyContent(this.artifactId, source.baseUpdate) ??
      findUndeclaredBodyContent(this.artifactId, source.localUpdate);
    this.whole.set(source, verdict);
    return verdict;
  }

  /** Undeclared content found before a failed proof read stays found. */
  private readDoc(doc: Y.Doc): DocRead {
    let unreadable: string | null = null;
    try {
      unreadable = undeclaredBodyContentInDoc(this.artifactId, doc);
      return {
        unreadable,
        snapshot:
          readArtifactBodyReplayProof(doc, this.artifactId)?.snapshot ?? null,
      };
    } catch {
      return { unreadable, snapshot: null };
    }
  }
}

export function inspectBodyCarrySources(
  artifactId: string,
  sources: readonly ArtifactBodyReplaySource[],
) {
  const reader = new BodyCarrySourceReader(artifactId);
  try {
    return reader.inspect(sources);
  } finally {
    reader.destroy();
  }
}
