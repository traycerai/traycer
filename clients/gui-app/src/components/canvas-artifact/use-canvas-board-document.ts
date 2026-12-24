import { canvasQueryKeys } from "@/lib/query-keys/canvas-query-keys";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { parseHtmlSource } from "@traycer/html-source";
import {
  adoptedFrameText,
  type CanvasFrameRegistry,
} from "./canvas-frame-registry";
import {
  readCanvasBoardDocument,
  type CanvasBoardDocument,
} from "./canvas-board-document";

/** The board as its page shows it, with the edits the page took in. */
export function useCanvasBoardDocument(
  artifactId: string,
  path: string,
  registry: CanvasFrameRegistry,
  active: boolean,
): {
  readonly data: CanvasBoardDocument | undefined;
  readonly isPending: boolean;
} {
  // Consume the snapshot itself: a discarded revision lets React Compiler
  // memoize the registry read and retain a previous file's bytes.
  const frame = useSyncExternalStore(registry.subscribe, () =>
    registry.get(path),
  );
  const { source, sha256 } = frame;
  const text = active ? adoptedFrameText(frame) : null;
  const adopted = useMemo(
    () =>
      text === null || sha256 === null
        ? null
        : { sha256, text, parsed: parseHtmlSource(text) },
    [text, sha256],
  );
  const hash =
    source?.kind === "artifact" &&
    Object.hasOwn(source.manifest.files, source.entryPath)
      ? source.manifest.files[source.entryPath].sha256
      : null;
  const read = useQuery(
    queryOptions({
      queryKey: canvasQueryKeys.source(artifactId, path, hash, source),
      enabled: active && hash !== null && adopted === null,
      staleTime: Infinity,
      retry: false,
      queryFn: ({ signal }) => {
        if (source === null) throw new Error("This artboard is unavailable.");
        return readCanvasBoardDocument(source, signal);
      },
    }),
  );
  return adopted === null ? read : { data: adopted, isPending: false };
}
