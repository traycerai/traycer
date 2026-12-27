import { queryOptions, useQuery } from "@tanstack/react-query";
import { readArtifactBlob } from "@/lib/files/read-artifact-blob";
import { htmlArtifactQueryKeys } from "@/lib/query-keys/html-artifact-query-keys";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";

/**
 * What a first comment on an element writes into its page: `insertTid`'s
 * attribute right after the tag's name, holding a random id.
 */
const COMMENT_MARKER =
  /(<[a-z][^\s<>/]*) data-tid="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/gi;
const COMMENT_MARKER_BYTES = ` data-tid="${"0".repeat(36)}"`.length;

type ManifestFile = ArtifactManifest["files"][string];

interface ChangedPage {
  readonly captured: ManifestFile;
  readonly live: ManifestFile;
  readonly readers: ComparisonReaders;
}

/** What reads a capture's files, and what reads the live page's. */
export interface ComparisonReaders {
  readonly captured: ArtifactReadSpan;
  readonly live: ArtifactReadSpan;
}

const NONE: readonly ChangedPage[] = [];
/** How soon a comparison whose pages could not be read is tried again. */
const READ_AGAIN_MS = 5_000;

/**
 * The pages that differ between a capture and the live page, where comments
 * could have made every difference: the same files, and each changed one an
 * html page longer by whole markers. Empty otherwise, so a real change is
 * nearly always told apart without a read.
 */
function pagesCommentsCouldChange(
  captured: ArtifactManifest,
  live: ArtifactManifest,
  readers: ComparisonReaders,
): readonly ChangedPage[] {
  const paths = Object.keys(captured.files);
  if (paths.length !== Object.keys(live.files).length) return NONE;
  const changed: ChangedPage[] = [];
  for (const path of paths) {
    if (!Object.hasOwn(live.files, path)) return NONE;
    const before = captured.files[path];
    const after = live.files[path];
    if (before.mediaType !== after.mediaType) return NONE;
    if (before.sha256 === after.sha256) continue;
    const added = after.byteLength - before.byteLength;
    if (
      !before.mediaType.startsWith("text/html") ||
      added <= 0 ||
      added % COMMENT_MARKER_BYTES !== 0
    )
      return NONE;
    changed.push({ captured: before, live: after, readers });
  }
  return changed;
}

async function readUnmarked(
  file: ManifestFile,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
): Promise<string> {
  const blob = await readArtifactBlob(file, readSpan, signal);
  return (await blob.text()).replaceAll(COMMENT_MARKER, "$1");
}

async function onlyMarkersAdded(
  page: ChangedPage,
  signal: AbortSignal,
): Promise<boolean> {
  const [captured, live] = await Promise.all([
    readUnmarked(page.captured, page.readers.captured, signal),
    readUnmarked(page.live, page.readers.live, signal),
  ]);
  return captured === live;
}

/**
 * Whether the live page is a capture with nothing but comments' own markers
 * added. `null` until its pages are read: a read that fails proves neither,
 * so it is tried again.
 */
export function useCommentMarkersOnly(
  captured: ArtifactManifest | null,
  live: ArtifactManifest | null,
  readers: ComparisonReaders,
): boolean | null {
  const pages =
    captured === null || live === null
      ? NONE
      : pagesCommentsCouldChange(captured, live, readers);
  const compared = useQuery(
    queryOptions<boolean>({
      queryKey: htmlArtifactQueryKeys.commentMarkers(pages),
      enabled: pages.length > 0,
      staleTime: Infinity,
      refetchInterval: (query) =>
        query.state.status === "error" ? READ_AGAIN_MS : false,
      queryFn: async ({ signal }) => {
        // A read that fails ends the comparison, and the other reads with it.
        const ended = new AbortController();
        const reading = AbortSignal.any([signal, ended.signal]);
        try {
          const answers = await Promise.all(
            pages.map((page) => onlyMarkersAdded(page, reading)),
          );
          return answers.every(Boolean);
        } finally {
          ended.abort();
        }
      },
    }),
  );
  return pages.length === 0 ? false : (compared.data ?? null);
}
