import { useEffect, useState } from "react";
import { z } from "zod";
import {
  snapshotManifestInput,
  type SnapshotPart,
} from "@traycer/protocol/host/open-view-machine";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import type { ResolvedSnapshotDiff } from "@/lib/chat/resolve-snapshot-diff-content";
import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import type { SelectedPaneProps } from "../opening/selected-pane";

export type SnapshotProof = Pick<
  SelectedPaneProps,
  "request" | "cut" | "binding" | "subscriberId" | "phase" | "fail" | "signal"
>;

const revision = z.object({ snapshot: z.string().regex(/^[a-f0-9]{64}$/u) });

interface Candidate {
  readonly proof: SnapshotProof;
  readonly rows: readonly Pick<AccumulatedChangeRow, "filePath" | "digest">[];
  readonly entries: readonly ResolvedSnapshotDiff[];
}

async function snapshotPart(
  path: string,
  digest: string | null,
  body: ResolvedSnapshotDiff | undefined,
): Promise<SnapshotPart> {
  const before = body?.beforeContent ?? null;
  const after = body?.afterContent ?? null;
  return [
    path,
    digest,
    before === null ? null : await fileContentRevision(before),
    after === null ? null : await fileContentRevision(after),
  ];
}

export async function verifySnapshotBody({
  proof,
  rows,
  entries,
}: Candidate): Promise<boolean> {
  const { resource } = proof.request;
  if (!proof.cut || resource.kind !== "chat" || !resource.snapshot)
    return false;
  const expected = revision.parse(JSON.parse(proof.cut.revision)).snapshot;
  const selection = resource.snapshot;
  const parts: SnapshotPart[] = [];
  if (selection.kind === "segment") {
    if (entries.length !== 1) return false;
    parts.push(await snapshotPart(entries[0].filePath, null, entries[0]));
  } else {
    const summaries = new Map(rows.map((row) => [row.filePath, row.digest]));
    const bodies = new Map(entries.map((entry) => [entry.filePath, entry]));
    if (bodies.size !== entries.length) return false;
    // Read one pair at a time. A bundle must not allocate a second copy of
    // every body while converting the installed strings back to UTF-8.
    for (const path of selection.filePaths) {
      if (proof.signal.aborted) return false;
      parts.push(
        await snapshotPart(path, summaries.get(path) ?? null, bodies.get(path)),
      );
      bodies.delete(path);
    }
    if (bodies.size !== 0) return false;
  }
  const input = snapshotManifestInput(
    proof.binding,
    proof.subscriberId,
    resource.chatId,
    selection,
    parts,
  );
  return (await fileContentRevision(input)) === expected;
}

function sameCandidate(a: Candidate | null, b: Candidate | null) {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    a.proof.cut !== b.proof.cut ||
    a.rows !== b.rows ||
    a.proof.signal !== b.proof.signal ||
    a.entries.length !== b.entries.length
  )
    return false;
  return a.entries.every((entry, index) => {
    const other = b.entries[index];
    return (
      entry.filePath === other.filePath &&
      entry.beforeContent === other.beforeContent &&
      entry.afterContent === other.afterContent
    );
  });
}

/** Keep the normal query observers mounted. Only the exact installed body set
 * can cross the initial confirmation. Subsequent updates use the live store. */
export function useSnapshotProof(
  proof: SnapshotProof | undefined,
  rows: readonly AccumulatedChangeRow[],
  entries: readonly ResolvedSnapshotDiff[],
  pending: boolean,
) {
  const next =
    proof?.phase === "confirmed" && !pending && entries.length > 0
      ? { proof, rows, entries }
      : null;
  const [candidate, setCandidate] = useState<Candidate | null>(next);
  const [verified, setVerified] = useState<Candidate | null>(null);
  if (!sameCandidate(candidate, next)) setCandidate(next);
  useEffect(() => {
    if (!candidate) return;
    let current = true;
    const finish = (matches: boolean) => {
      if (!current || candidate.proof.signal.aborted) return;
      if (matches) setVerified(candidate);
      else candidate.proof.fail();
    };
    void verifySnapshotBody(candidate).then(finish, () => finish(false));
    return () => {
      current = false;
    };
  }, [candidate]);
  return pending || (candidate !== null && candidate !== verified);
}
