import {
  MAX_ARTIFACT_SESSION_RECORDS,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { BodyRecordsOpening } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import * as Y from "yjs";
import {
  containsDeleteRanges,
  snapshotContainsSnapshot,
} from "./body-update-coverage";
import { decodeSnapshot, type SessionRecords } from "./session-records";

interface HeldUpdate {
  readonly docGuid: string;
  readonly knownSeq: number | undefined;
  readonly update: Uint8Array | undefined;
  readonly restored?: true | undefined;
}

/** Local only. The server receives an ordinary placing with these same sessions. */
export type CheckedPlacing = ArtifactPlacing & {
  readonly required?: BodyRecordsOpening & {
    readonly sessions: ArtifactPlacing["sessions"];
    readonly publishedSeq: number;
  };
};

function coveredSessions(
  records: SessionRecords,
  heldSince: number,
  edits: readonly HeldUpdate[],
  placed: ArtifactPlacing,
) {
  const required = new Set<string>();
  const byDoc = new Map(
    placed.sessions.map((session) => [session.docGuid, session]),
  );
  for (const edit of edits) {
    if (
      edit.restored ||
      edit.knownSeq === undefined ||
      edit.knownSeq < heldSince
    )
      return undefined;
    if (records.get(edit.docGuid)?.length !== 0) continue;
    if (edit.update === undefined) return undefined;
    const { ds } = Y.decodeUpdate(edit.update);
    if (ds.clients.size === 0) continue;
    const stated = byDoc.get(edit.docGuid);
    if (stated === undefined) return undefined;
    const snapshot = decodeSnapshot(stated.snapshotBase64);
    if (!snapshot || !containsDeleteRanges(snapshot.ds, ds)) return undefined;
    required.add(edit.docGuid);
  }
  if (required.size === 0) return undefined;
  return required;
}

/**
 * Check the actual statement, after the per-snapshot and session limits.
 * An update may carry only part of an edit. Neither a session name nor an
 * insertion clock says that the original deletion is accounted for.
 */
export function checkedPlacing(
  records: SessionRecords,
  docGuid: string,
  edits: readonly HeldUpdate[],
  placed: ArtifactPlacing | undefined,
): CheckedPlacing | undefined {
  const { opening, heldSince } = records;
  if (
    opening?.docGuid !== docGuid ||
    placed === undefined ||
    heldSince === undefined ||
    placed.onPublishedSeq !== heldSince ||
    records.outdated
  )
    return undefined;
  const required = coveredSessions(records, heldSince, edits, placed);
  if (!required) return undefined;
  return {
    ...placed,
    required: {
      ...opening,
      publishedSeq: heldSince,
      sessions: placed.sessions.filter((session) =>
        required.has(session.docGuid),
      ),
    },
  };
}

/** Joining queued edits can restate or drop an earlier session. Fail closed
 * if the new statement no longer covers a required deletion. */
export function stillCovers(placed: CheckedPlacing): boolean {
  return (
    placed.required?.sessions.every((earlier) => {
      const stated = placed.sessions.find(
        (session) => session.docGuid === earlier.docGuid,
      );
      if (!stated) return false;
      if (stated.snapshotBase64 === earlier.snapshotBase64) return true;
      const before = decodeSnapshot(earlier.snapshotBase64);
      const after = decodeSnapshot(stated.snapshotBase64);
      return !!before && !!after && snapshotContainsSnapshot(after, before);
    }) ?? true
  );
}

/** Never extend the time or scope of an earlier answer by batching it. */
export function joinedRequirements(
  first: CheckedPlacing,
  second: CheckedPlacing,
) {
  const a = first.required,
    b = second.required;
  if (!a || !b) return a ?? b;
  const sessions = new Map(
    [...a.sessions, ...b.sessions].map((item) => [item.docGuid, item]),
  );
  // Keep at most one required snapshot per document. A newer snapshot
  // can replace the earlier one only if it proves everything it did.
  if (
    a.stamp !== b.stamp ||
    a.publishedSeq !== b.publishedSeq ||
    sessions.size > MAX_ARTIFACT_SESSION_RECORDS ||
    !stillCovers({ ...first, sessions: [...sessions.values()] })
  )
    return { ...a, stamp: "" };
  return {
    ...a,
    expires: Math.min(a.expires, b.expires),
    sessions: [...sessions.values()],
  };
}
