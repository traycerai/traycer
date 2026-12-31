import { useLayoutEffect, useMemo, useState } from "react";
import type {
  EpicIndexLocalHead,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactHead } from "@traycer/protocol/persistence/epic/artifacts";
import type { IndexArtifactContent } from "@/hooks/epic/use-index-artifact-content";
import {
  indexArtifactMountFor,
  indexArtifactSourcePaths,
  type IndexPageMount,
} from "@/lib/artifacts/index-artifact-paths";
import type { OutsideLookup } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
import type { IndexPinContentWithRefs } from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

/** A head a content pin answers: `confirmed`, or `local`. */
export type ShownHead = ArtifactHead | EpicIndexLocalHead;

/** An indexed task's outside references resolve on the lane, never here. */
export const NO_PROJECTED_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };

/**
 * The manifest of `head` as a page serves it, kept across answers that name
 * the same files: an answer that only restates them (`confirmed` after
 * `local`, a later capture time) reloads nothing.
 */
export function useServedManifest(
  head: ShownHead | null,
): ArtifactManifest | null {
  const fresh = useMemo(
    () =>
      head === null
        ? null
        : {
            files: Object.fromEntries(
              Object.entries(head.files).map(
                ([path, { sha256, byteLength, mediaType }]) => [
                  path,
                  { sha256, byteLength, mediaType },
                ],
              ),
            ),
          },
    [head],
  );
  const [kept, setKept] = useState(fresh);
  const same =
    kept === fresh ||
    (kept !== null && fresh !== null && sameServedFiles(kept, fresh));
  if (!same) setKept(fresh);
  return useLivePublication(same ? kept : fresh, head);
}

/** A publication update changes how a missing read ends, without changing
 * the bytes or reloading the frame. Historical stamps have no upload state. */
export function useLivePublication(
  stable: ArtifactManifest | null,
  head: ShownHead | ArtifactManifest | null,
): ArtifactManifest | null {
  const live = useMemo(() => {
    if (stable === null) return null;
    let current: ShownHead | ArtifactManifest | null = null;
    return {
      manifest: {
        ...stable,
        isPublished: (path: string) =>
          current?.files[path]?.status === "published",
      },
      replace: (next: ShownHead | ArtifactManifest | null) => {
        current = next;
      },
    };
  }, [stable]);
  useLayoutEffect(() => live?.replace(head), [live, head]);
  return live?.manifest ?? null;
}

function sameServedFiles(a: ArtifactManifest, b: ArtifactManifest): boolean {
  const paths = Object.keys(a.files);
  if (paths.length !== Object.keys(b.files).length) return false;
  return paths.every((path) => {
    if (!Object.hasOwn(b.files, path)) return false;
    const before = a.files[path];
    const after = b.files[path];
    return (
      before.sha256 === after.sha256 &&
      before.byteLength === after.byteLength &&
      before.mediaType === after.mediaType
    );
  });
}

/** The current row of `content`, where the pin has answered with one. */
export function rowOf(
  content: IndexArtifactContent | null,
): EpicIndexPinnedRow | null {
  return content?.state === "shown" || content?.state === "unavailable"
    ? content.row
    : null;
}

/** The head a shown answer carries. */
export function shownHeadOf(
  content: IndexArtifactContent | null,
): ShownHead | null {
  return content?.state === "shown" &&
    content.shown.content.refs.refs === "head"
    ? content.shown.content.refs.head
    : null;
}

/** What a served page needs from one shown answer, kept while it holds. */
export interface ServedHead {
  readonly manifest: ArtifactManifest;
  readonly treePath: string;
  readonly entryPath: string;
  readonly readSpan: ArtifactReadSpan;
}

/**
 * The shown answer's head, mounted where its own row places it and read
 * through its reader.
 */
export function useServedHead(
  content: IndexArtifactContent | null,
  head: ShownHead | null,
): ServedHead | null {
  const manifest = useServedManifest(head);
  const shown = content?.state === "shown" ? content.shown : null;
  const paths = shown === null ? null : indexArtifactSourcePaths(shown.row);
  const treePath = paths?.treePath ?? null;
  const entryPath = paths?.entryPath ?? null;
  const readSpan = shown?.reader.readSpan ?? null;
  return useMemo(
    () =>
      manifest === null ||
      treePath === null ||
      entryPath === null ||
      readSpan === null ||
      !sandboxCanMount(treePath, entryPath)
        ? null
        : { manifest, treePath, entryPath, readSpan },
    [manifest, treePath, entryPath, readSpan],
  );
}

/**
 * Whether the sandbox can mount a page at `treePath` and open `entryPath`
 * there: the index names longer paths than the sandbox serves.
 */
export function sandboxCanMount(treePath: string, entryPath: string): boolean {
  return (
    (treePath === "" || isArtifactPath(treePath)) &&
    isArtifactPath(treePath === "" ? entryPath : `${treePath}/${entryPath}`)
  );
}

/** Whether `content` shows the pin's answer rather than content kept from an earlier one. */
export function showsAnswer(content: IndexArtifactContent | null): boolean {
  return content?.state === "shown" && content.shown.answered;
}

/** Content a tile showed as Latest on the pin's live answer, and what it was shown under. */
interface LatestShown {
  readonly scope: string;
  readonly content: IndexPinContentWithRefs;
  /** The version the tab had chosen, `null` for none. */
  readonly selection: string | null;
}

/**
 * Whether a tile keeps showing Latest while its pin waits for its next
 * answer (`continuing`), or while it keeps that content through an answer
 * without content (`holding`, which includes `continuing`): only the content
 * it showed as Latest on the pin's live answer, under the same reader and
 * the same chosen version, so nothing is mounted or read again. A previous
 * answer alone never makes Latest: a new mount, a new choice, a new reader,
 * or a tile that showed a capture takes it as kept content. `settle` is
 * told, once the version is chosen, whether this render shows Latest.
 */
export function useLatestThroughGap(
  content: IndexArtifactContent | null,
  selection: string | null,
): {
  readonly continuing: boolean;
  readonly holding: boolean;
  readonly settle: (latest: boolean) => void;
} {
  const [kept, setKept] = useState<LatestShown | null>(null);
  const shown = content?.state === "shown" ? content.shown : null;
  const same =
    shown !== null &&
    kept !== null &&
    kept.scope === shown.reader.scope &&
    kept.content === shown.content &&
    kept.selection === selection;
  const continuing = same && shown.awaiting;
  const holding = same && !shown.answered;
  return {
    continuing,
    holding,
    settle: (latest) => {
      let next: LatestShown | null = holding ? kept : null;
      if (shown?.answered === true)
        next = same
          ? kept
          : { scope: shown.reader.scope, content: shown.content, selection };
      if (!latest) next = null;
      if (next !== kept) setKept(next);
    },
  };
}

/**
 * How a page looks outside its artifact: a captured version not at all, the
 * pin's answer against the tree as it is now, and content not answered now
 * not until the pin answers, since its location may be stale.
 */
export function outsideLookupFor(
  latest: boolean,
  answered: boolean,
): OutsideLookup {
  if (!latest) return "none";
  return answered ? "live" : "paused";
}

/**
 * Where a saved page with `files` mounts on `row`
 * ({@link indexArtifactMountFor}), where the sandbox can mount it.
 */
export function mountedPage(
  row: EpicIndexPinnedRow,
  files: Readonly<Record<string, unknown>>,
  entryPath: string | null,
): IndexPageMount | null {
  const mount = indexArtifactMountFor(row, files, entryPath);
  return mount === null || !sandboxCanMount(mount.treePath, mount.entryPath)
    ? null
    : mount;
}

/** The mount last seen at the same place, so an equal one keeps the page. */
export function useStableMount(
  mount: IndexPageMount | null,
): IndexPageMount | null {
  const [kept, setKept] = useState(mount);
  const same =
    kept === mount ||
    (kept !== null &&
      mount !== null &&
      kept.treePath === mount.treePath &&
      kept.entryPath === mount.entryPath &&
      kept.placedAt === mount.placedAt);
  if (!same) setKept(mount);
  return same ? kept : mount;
}
