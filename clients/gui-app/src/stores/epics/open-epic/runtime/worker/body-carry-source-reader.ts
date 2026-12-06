import * as Y from "yjs";
import type { ArtifactBodyReplaySource } from "../artifact-room-tier";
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

/** The content check and placement share the exact immutable intervals of this capture. */
export function inspectBodyCarrySources(
  artifactId: string,
  sources: readonly ArtifactBodyReplaySource[],
) {
  const intervals = new Map<ArtifactBodyReplaySource, BodyCarryInterval>();
  let history:
    | { doc: Y.Doc; endpoint: Uint8Array; after: Y.Snapshot | null }
    | undefined;
  let unreadable: string | null = null;
  function read(doc: Y.Doc) {
    try {
      unreadable ??= undeclaredBodyContentInDoc(artifactId, doc);
      return readArtifactBodyReplayProof(doc, artifactId)?.snapshot ?? null;
    } catch {
      return null;
    }
  }
  try {
    for (const source of sources) {
      if (source instanceof SequentialRendererCut) {
        if (history?.endpoint !== source.baseUpdate) {
          history?.doc.destroy();
          const doc = new Y.Doc({ gc: false });
          Y.applyUpdate(doc, source.baseUpdate);
          history = { doc, endpoint: source.baseUpdate, after: read(doc) };
        }
        const before = history.after;
        Y.applyUpdate(history.doc, source.rawUpdate);
        history.after = read(history.doc);
        history.endpoint = source.localUpdate;
        intervals.set(source, { before, after: history.after });
      } else {
        unreadable =
          findUndeclaredBodyContent(artifactId, source.baseUpdate) ??
          findUndeclaredBodyContent(artifactId, source.localUpdate);
      }
      if (unreadable !== null) break;
    }
    return { intervals, unreadable };
  } finally {
    history?.doc.destroy();
  }
}
