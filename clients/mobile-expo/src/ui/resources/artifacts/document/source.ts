import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  decodeMarkdownRevision,
  MARKDOWN_REVISION_HEAD_PATH,
} from "@traycer/protocol/persistence/epic/markdown-revision";
import type { MarkdownArtifactKind } from "@traycer/protocol/common/registry";
import { useMemo } from "react";
import type { Remote } from "../../../../live/directory/rpc";
import { useLoad } from "../../files/load";
import {
  artifactBody,
  useArtifactBody,
  type ArtifactBody,
  type Body,
} from "../body";
import { readBytes, type ObjectRef } from "../objects";
import type { ArtifactViewProps, ArtifactOf } from "../useArtifact";
import { documentReader } from "./node";

export type MarkdownRecord = ArtifactOf<MarkdownArtifactKind>;

/** A saved revision holds the body of an artifact that names one. */
function revisionOf(artifact: MarkdownRecord): ObjectRef | null {
  const files = "head" in artifact ? artifact.head?.files : undefined;
  return files !== undefined &&
    Object.hasOwn(files, MARKDOWN_REVISION_HEAD_PATH)
    ? files[MARKDOWN_REVISION_HEAD_PATH]
    : null;
}

async function readRevision(
  remote: Remote,
  epicId: string,
  revision: ObjectRef,
  signal: AbortSignal,
): Promise<readonly JsonContent[]> {
  const bytes = await readBytes(remote, epicId, revision, null, signal);
  return decodeMarkdownRevision(bytes).document.content ?? [];
}

export interface ArtifactDocument {
  readonly status: "loading" | "ready" | "failed";
  readonly nodes: readonly JsonContent[];
  /** The computer is still bringing its copy up to date. */
  readonly behind: boolean;
  /** The live document, when the body is one. */
  readonly body: Body | null;
  /** `null` when this document cannot be changed here. */
  readonly write: ArtifactBody["write"] | null;
  readonly stand: ArtifactBody["stand"];
  readonly reload: () => void;
}

const EMPTY: readonly JsonContent[] = [];

export function useDocument({
  remote,
  task,
  artifact,
  records,
}: ArtifactViewProps<MarkdownArtifactKind>): ArtifactDocument {
  const revision = revisionOf(artifact);
  const { body, write, stand } = useArtifactBody(
    remote,
    task.id,
    revision === null ? artifact.id : null,
    records.epoch,
  );
  const { fragment, changes } = body;
  const read = useMemo(
    () => (fragment === null ? null : documentReader(fragment)),
    [fragment],
  );
  const live = useMemo(
    () => (read === null || changes === 0 ? EMPTY : read()),
    [read, changes],
  );
  const { result, reload } = useLoad<readonly JsonContent[]>({
    remote,
    subject: artifact.id,
    revision: revision?.sha256 ?? "",
    recent: null,
    load: async (source) =>
      source === null || revision === null
        ? EMPTY
        : await readRevision(source, task.id, revision, source.signal),
  });
  if (revision !== null)
    return {
      status:
        result.status === "ready"
          ? "ready"
          : result.status === "error"
            ? "failed"
            : "loading",
      nodes: result.status === "ready" ? result.data : EMPTY,
      behind: result.status === "ready" && result.stale,
      body: null,
      write: null,
      stand,
      reload,
    };
  return {
    status:
      body.status === "unavailable"
        ? "failed"
        : fragment === null
          ? "loading"
          : "ready",
    nodes: live,
    behind: body.behind,
    body,
    write: body.status === "ready" && !body.readOnly ? write : null,
    stand,
    reload,
  };
}

const PATIENCE_MS = 30_000;

/** An artifact's nodes, read once with nothing kept open. */
export function readDocument(
  remote: Remote,
  epicId: string,
  artifact: MarkdownRecord,
  authorityEpoch: string,
): Promise<readonly JsonContent[]> {
  const revision = revisionOf(artifact);
  if (revision !== null)
    return readRevision(remote, epicId, revision, remote.signal);
  return new Promise((resolve, reject) => {
    const body = artifactBody(remote, epicId, artifact.id, authorityEpoch);
    const timer = setTimeout(
      () => end(() => reject(new Error("Still loading."))),
      PATIENCE_MS,
    );
    const leave = body.subscribe(() => {
      const { status, fragment } = body.get();
      if (status === "unavailable")
        end(() => reject(new Error("Unavailable.")));
      else if (fragment !== null) {
        const nodes = documentReader(fragment)();
        end(() => resolve(nodes));
      }
    });
    function end(settle: () => void): void {
      clearTimeout(timer);
      settle();
      leave();
    }
  });
}
